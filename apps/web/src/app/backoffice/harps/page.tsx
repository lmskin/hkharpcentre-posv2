import { HarpManagementPanel } from "@/components/HarpManagementPanel";

export const dynamic = "force-dynamic";

export default function BackOfficeHarpsPage() {
  return <HarpManagementPanel embedded initialTab="list" />;
}
