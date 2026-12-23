import { NextResponse } from "next/server";
import { z } from "zod";
import {
  applyAutoCustomerGradesTx,
  calculateFifoValuation,
  checkBillsIntegrity,
  compareBills,
  formatHktBusinessDate,
  getCustomerSalesAndGradeAnalysis,
  getErunMaintConfig,
  hasRolePermission,
  verifyProductCosts,
  type AutoGradeThreshold,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

const ApplyAutoGradeBodySchema = z.object({
  action: z.literal("apply_auto_grade"),
  updates: z
    .array(
      z.object({
        customerId: z.number().int().positive(),
        newGradeId: z.number().int().positive(),
      }),
    )
    .min(1, "沒有需要升級的客戶紀錄"),
});

function optYmd(raw: string | null): string | undefined {
  if (!raw || !raw.trim()) return undefined;
  return YMD_RE.test(raw.trim()) ? raw.trim() : undefined;
}

function optInt(raw: string | null): number | undefined {
  if (!raw || !raw.trim()) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) ? n : undefined;
}

function asBool(raw: string | null, defaultValue: boolean): boolean {
  if (raw === null) return defaultValue;
  return raw === "1" || raw === "true";
}

export async function GET(request: Request) {
  const auth = await requireAuthenticatedSession(4);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  try {
    const sp = new URL(request.url).searchParams;
    const tool = sp.get("tool") ?? "check_bills";
    const today = formatHktBusinessDate();
    const shopId = auth.session.shopId;

    if (tool === "verify_cost" || tool === "fifo_valuation") {
      const [permCost, erunCfg] = await Promise.all([
        hasRolePermission(auth.session.roleLevel, "VIEW_COST"),
        getErunMaintConfig().catch(() => null),
      ]);
      const minCostLvl = erunCfg?.posParams.authorityThresholds.vdaShowCost ?? 4;
      if (!permCost || auth.session.roleLevel < minCostLvl) {
        return NextResponse.json({ error: "權限不足（查閱成本工具需要 VIEW_COST 權限）" }, { status: 403 });
      }
    }

    if (tool === "check_bills") {
      const fromDate = optYmd(sp.get("from")) ?? `${today.slice(0, 8)}01`;
      const toDate = optYmd(sp.get("to")) ?? today;
      return NextResponse.json(
        await checkBillsIntegrity({
          shopId,
          fromDate,
          toDate,
          docType: sp.get("docType") ?? undefined,
          invoiceNo: sp.get("invoiceNo") ?? undefined,
          limit: optInt(sp.get("limit")),
        }),
      );
    }

    if (tool === "compare_bills") {
      const invoiceNoA = (sp.get("a") ?? "").trim();
      const invoiceNoB = (sp.get("b") ?? "").trim();
      if (!invoiceNoA) {
        return NextResponse.json({ error: "請輸入單號 A" }, { status: 400 });
      }
      const result = await compareBills({ invoiceNoA, invoiceNoB: invoiceNoB || undefined, shopId });
      if ("error" in result && result.error) {
        return NextResponse.json({ error: result.error }, { status: 404 });
      }
      return NextResponse.json(result);
    }

    if (tool === "verify_cost") {
      return NextResponse.json(
        await verifyProductCosts({
          shopId,
          categoryC1: optInt(sp.get("categoryC1")),
          q: sp.get("q") ?? undefined,
          driftPct: optInt(sp.get("driftPct")),
          limit: optInt(sp.get("limit")),
        }),
      );
    }

    if (tool === "fifo_valuation") {
      return NextResponse.json(
        await calculateFifoValuation({
          shopId,
          asOfDate: optYmd(sp.get("asOfDate")) ?? today,
          categoryC1: optInt(sp.get("categoryC1")),
          q: sp.get("q") ?? undefined,
          positiveOnly: asBool(sp.get("positiveOnly"), true),
          limit: optInt(sp.get("limit")),
        }),
      );
    }

    if (tool === "customer_grades") {
      let thresholds: AutoGradeThreshold[] = [];
      const rawTh = sp.get("thresholds");
      if (rawTh) {
        try {
          const parsed = JSON.parse(rawTh) as Array<{ gradeId: unknown; minSpendHkd: unknown }>;
          if (Array.isArray(parsed)) {
            thresholds = parsed
              .map((t) => ({ gradeId: Number(t.gradeId), minSpendHkd: Number(t.minSpendHkd) }))
              .filter((t) => Number.isInteger(t.gradeId) && t.gradeId > 0 && Number.isFinite(t.minSpendHkd) && t.minSpendHkd > 0);
          }
        } catch {
          // Ignore malformed thresholds JSON
        }
      }
      return NextResponse.json(
        await getCustomerSalesAndGradeAnalysis({
          shopId,
          fromDate: optYmd(sp.get("from")),
          toDate: optYmd(sp.get("to")),
          birthdayMonth: optInt(sp.get("birthdayMonth")),
          gradeId: optInt(sp.get("gradeId")),
          onlyUpgradeCandidates: asBool(sp.get("onlyUpgrades"), false),
          onlyWithArBalance: asBool(sp.get("onlyAr"), false),
          q: sp.get("q") ?? undefined,
          thresholds,
          limit: optInt(sp.get("limit")),
        }),
      );
    }

    return NextResponse.json({ error: `不支援的工具類型：${tool}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "載入核數工具資料失敗" },
      { status: 422 },
    );
  }
}

export async function POST(request: Request) {
  const auth = await requireAuthenticatedSession(5);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const raw = await request.json().catch(() => null);
  const parsed = ApplyAutoGradeBodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "未知或無效的操作指令", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  try {
    const res = await applyAutoCustomerGradesTx({
      shopId: auth.session.shopId,
      updates: parsed.data.updates,
      staffId: auth.session.staffId,
    });
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "批量升級會員失敗" },
      { status: 422 },
    );
  }
}
