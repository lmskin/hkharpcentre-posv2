import { NextResponse } from "next/server";
import { z } from "zod";
import {
  adjustCustomerPointsTx,
  countCustomers,
  getCustomerCrmDetail,
  getCustomerPointLedger,
  getNextCustomerLegacyId,
  listCustomerGrades,
  searchCustomers,
  upsertCustomerRecord,
  type CustomerSearchField,
  type CustomerSortBy,
} from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";
import { syncNewCustomerToGoogleContacts } from "@/lib/google-contacts";

const AdjustPointsSchema = z.object({
  action: z.literal("adjust_points"),
  customerId: z.number().int().positive(),
  deltaPoints: z.number().int().refine((n) => n !== 0, "必須為非零整數"),
  reason: z.string().trim().min(1).max(120),
});

const UpsertCustomerSchema = z.object({
  id: z.number().int().positive().optional(),
  legacyId: z.string().trim().max(32).optional(),
  gradeId: z.number().int().positive().nullable().optional(),
  cardNo: z.string().trim().max(40).optional(),
  nameZh: z.string().trim().min(1).max(160),
  nameEn: z.string().trim().max(160).optional(),
  phone: z.string().trim().max(40).optional(),
  phone2: z.string().trim().max(40).optional(),
  contactName: z.string().trim().max(120).optional(),
  email: z.string().trim().max(160).optional(),
  address: z.string().trim().max(300).optional(),
  districtCode: z.number().int().min(0).max(99).optional(),
  remarks: z.string().trim().max(300).optional(),
  demographics: z.record(z.string(), z.unknown()).nullable().optional(),
});

export async function GET(request: Request) {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const url = new URL(request.url);
  if (url.searchParams.get("nextId") === "1") {
    const nextLegacyId = await getNextCustomerLegacyId();
    return NextResponse.json({ nextLegacyId });
  }
  const customerIdRaw = url.searchParams.get("customerId");
  if (customerIdRaw) {
    const cid = Number(customerIdRaw);
    const [ledger, crmDetail] = await Promise.all([
      getCustomerPointLedger(cid),
      getCustomerCrmDetail(cid),
    ]);
    return NextResponse.json({ ledger, crmDetail });
  }
  const q = url.searchParams.get("q") ?? undefined;
  const searchFieldRaw = url.searchParams.get("searchField") ?? "all";
  const searchField: CustomerSearchField =
    searchFieldRaw === "id" || searchFieldRaw === "name" || searchFieldRaw === "phone"
      ? searchFieldRaw
      : "all";
  const sortByRaw = url.searchParams.get("sortBy") ?? "newest_id";
  const sortBy: CustomerSortBy = sortByRaw === "points" ? "points" : "newest_id";
  const page = Math.max(1, Number(url.searchParams.get("page") ?? "1") || 1);
  const pageSize = Math.min(200, Math.max(1, Number(url.searchParams.get("pageSize") ?? url.searchParams.get("limit") ?? "50") || 50));
  const [customers, total, grades] = await Promise.all([
    searchCustomers({ q, searchField, sortBy, limit: pageSize, offset: (page - 1) * pageSize }),
    countCustomers(q, searchField),
    listCustomerGrades(),
  ]);
  return NextResponse.json({
    customers,
    grades,
    total,
    page,
    pageSize,
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
  });
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  if (body && typeof body === "object" && (body as { action?: unknown }).action === "adjust_points") {
    const auth = await requireAuthenticatedSession(4);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    const parsedAdj = AdjustPointsSchema.safeParse(body);
    if (!parsedAdj.success) {
      return NextResponse.json({ error: "積分調整資料錯誤", issues: parsedAdj.error.issues }, { status: 400 });
    }
    try {
      const res = await adjustCustomerPointsTx({
        customerId: parsedAdj.data.customerId,
        deltaPoints: parsedAdj.data.deltaPoints,
        reason: parsedAdj.data.reason,
        staffId: auth.session.staffId,
        shopId: auth.session.shopId,
      });
      return NextResponse.json(res, { status: 200 });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "積分調整失敗" },
        { status: 422 },
      );
    }
  }

  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const parsed = UpsertCustomerSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid customer payload", issues: parsed.error.issues }, { status: 400 });
  }

  try {
    const isNewCustomer = !parsed.data.id;
    const res = await upsertCustomerRecord(parsed.data);
    if (isNewCustomer) {
      const googleContactsSync = await syncNewCustomerToGoogleContacts({
        legacyId: res.legacyId,
        nameZh: parsed.data.nameZh,
        nameEn: parsed.data.nameEn,
        phone: parsed.data.phone,
        phone2: parsed.data.phone2,
        email: parsed.data.email,
        address: parsed.data.address,
        remarks: parsed.data.remarks,
      });
      return NextResponse.json({ ...res, googleContactsSync }, { status: 201 });
    }
    return NextResponse.json(res, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "儲存會員資料失敗" },
      { status: 422 },
    );
  }
}
