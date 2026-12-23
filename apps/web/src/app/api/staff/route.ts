import { NextResponse } from "next/server";
import { z } from "zod";
import {
  authorizeManagerOverride,
  deactivateBosStaff,
  hasRolePermission,
  listBosStaff,
  listStaffPage,
  upsertBosStaff,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";

const UpsertStaffSchema = z.object({
  id: z.number().int().positive().optional(),
  legacyId: z.string().trim().min(1).max(32),
  displayName: z.string().trim().min(1).max(120),
  roleLevel: z.number().int().min(1).max(5),
  shopId: z.number().int().positive(),
  phone: z.string().trim().max(40).optional(),
  cardNo: z.string().trim().max(40).optional(),
  active: z.boolean().optional(),
  newPassword: z.string().max(120).optional(),
  newPin: z.string().trim().max(12).optional(),
  managerPin: z.string().trim().max(32).optional(),
});

const DeleteStaffSchema = z.object({
  id: z.number().int().positive().optional(),
});

async function requireL5OrManagerPin(managerPin?: string) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return auth;
  if (auth.session.roleLevel >= 5 || (await hasRolePermission(auth.session.roleLevel, "MANAGE_STAFF"))) {
    return auth;
  }
  if (managerPin && managerPin.trim() !== "") {
    const override = await authorizeManagerOverride(managerPin, 5);
    if (override) {
      return { ok: true as const, session: { ...override, exp: 0 } };
    }
    return { ok: false as const, status: 403 as const, error: "系統管理員 PIN 無效或權限不足 (需要 L5)" };
  }
  return { ok: false as const, status: 403 as const, error: "權限不足 (需要 MANAGE_STAFF / L5)" };
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get("admin") === "1") {
    const auth = await requireAuthenticatedSession(4);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const includeInactive = url.searchParams.get("includeInactive") === "1";
    const result = await listBosStaff({
      q: url.searchParams.get("q") ?? undefined,
      includeInactive,
    });
    return NextResponse.json(result);
  }

  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const result = await listStaffPage({
    q: url.searchParams.get("q") ?? undefined,
    page: Number(url.searchParams.get("page") ?? "1"),
    pageSize: Number(url.searchParams.get("pageSize") ?? "12"),
    activeOnly: true,
  });
  return NextResponse.json(result);
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const rawPin =
    body && typeof body === "object" && typeof (body as { managerPin?: unknown }).managerPin === "string"
      ? (body as { managerPin: string }).managerPin
      : undefined;
  const auth = await requireL5OrManagerPin(rawPin);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const parsed = UpsertStaffSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "職員資料格式錯誤", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const { managerPin: _pin, ...staffData } = parsed.data;
    const res = await upsertBosStaff(staffData);
    return NextResponse.json(res, { status: res.created ? 201 : 200 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "儲存職員資料失敗" },
      { status: 422 },
    );
  }
}

export async function DELETE(request: Request) {
  const auth = await requireAuthenticatedSession(5);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const url = new URL(request.url);
  const body = await request.json().catch(() => null);
  const parsed = DeleteStaffSchema.safeParse(body ?? {});
  const idParam = url.searchParams.get("id");
  const id = parsed.success && parsed.data.id ? parsed.data.id : idParam ? Number(idParam) : NaN;
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "請提供有效的職員 ID" }, { status: 400 });
  }

  try {
    const res = await deactivateBosStaff(id);
    return NextResponse.json(res);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "停用職員失敗" },
      { status: 422 },
    );
  }
}
