import { CatalogManagementPanel } from "@/components/CatalogManagementPanel";

export const dynamic = "force-dynamic";

export default function CategoriesBackOfficePage() {
  return <CatalogManagementPanel embedded initialTab="categories" />;
}
