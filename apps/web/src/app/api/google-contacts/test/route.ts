import { NextResponse } from "next/server";
import { hasRolePermission } from "@hkharp/db";
import { requireAuthenticatedSession } from "@/lib/session";
import { testGoogleContactsConnection } from "@/lib/google-contacts";

export const dynamic = "force-dynamic";

export async function POST() {
  const auth = await requireAuthenticatedSession(1);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const canManage =
    auth.session.roleLevel >= 5 || (await hasRolePermission(auth.session.roleLevel, "MANAGE_SETTINGS"));
  if (!canManage) {
    return NextResponse.json({ error: "Insufficient authority level (requires MANAGE_SETTINGS / L5)" }, { status: 403 });
  }

  const result = await testGoogleContactsConnection();
  return NextResponse.json(result, { status: result.ok ? 200 : 422 });
}
