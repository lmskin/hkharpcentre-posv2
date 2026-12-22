import { CatalogManagementPanel } from "@/components/CatalogManagementPanel";

export const dynamic = "force-dynamic";

export default function ProductsBackOfficePage() {
  return <CatalogManagementPanel embedded initialTab="products" />;
}
