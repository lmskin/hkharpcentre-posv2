import { redirect } from "next/navigation";
import {
  getErunMaintConfig,
  listCatalogProducts,
  listPosMenusWithButtons,
  resolveActiveStoreContext,
  searchCustomers,
} from "@hkharp/db";
import type { PromotionRule } from "@hkharp/domain/promotion-engine";
import { getCurrentSession, isAuthRequired } from "@/lib/session";
import { PosClassicClient } from "@/components/PosClassicClient";
import { STARTER_CATALOG } from "@/lib/sample-catalog";

/** Loads initial catalog/CRM/menu data and renders the Classic Cashier till. */
export async function renderCashierPage() {
  const authReq = isAuthRequired();
  const session = await getCurrentSession();
  if (!session && authReq) {
    redirect("/login?next=/");
  }

  const [storeContext, menus, initialProducts, initialCustomers, erunCfg] = await Promise.all([
    resolveActiveStoreContext(session?.shopId).catch(() => null),
    listPosMenusWithButtons().catch(() => []),
    listCatalogProducts(60).catch(() => null),
    searchCustomers({ limit: 20 }).catch(() => []),
    getErunMaintConfig().catch(() => null),
  ]);

  return (
    <PosClassicClient
      session={session}
      authRequired={authReq}
      storeContext={storeContext}
      menus={menus}
      initialProducts={initialProducts ?? STARTER_CATALOG.map((item) => ({ ...item, excludeFromCrmBonus: false }))}
      initialCustomers={initialCustomers}
      initialPosParams={erunCfg?.posParams ?? null}
      initialPromoRules={(erunCfg?.promotionRules as PromotionRule[] | undefined) ?? []}
      bridgeUrl={
        process.env.HARDWARE_BRIDGE_URL ??
        process.env.NEXT_PUBLIC_HARDWARE_BRIDGE_URL ??
        "http://127.0.0.1:17880"
      }
      bridgeToken={session ? (process.env.HARDWARE_BRIDGE_TOKEN ?? "dev-local-bridge-token-change-me") : ""}
    />
  );
}
