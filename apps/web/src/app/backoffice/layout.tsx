import { redirect } from "next/navigation";
import { getCurrentSession, isAuthRequired } from "@/lib/session";

export default async function BackOfficeLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getCurrentSession();
  if (!session && isAuthRequired()) {
    redirect("/login");
  }
  return <>{children}</>;
}
