"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { OfficeTxnPanel } from "@/components/OfficeTxnPanel";
import type { PosMenuGroup, PosProduct } from "@/components/PosRegisterClient";

export function OfficeTransactionClient({
  menus = [],
  staffLabel = "5002 Morris",
}: {
  menus?: PosMenuGroup[];
  staffLabel?: string;
}) {
  const router = useRouter();
  const [products, setProducts] = useState<PosProduct[]>([]);
  const seqRef = useRef(0);

  async function search(query: string) {
    const seq = ++seqRef.current;
    try {
      const res = await fetch(`/api/products?q=${encodeURIComponent(query)}&active=active&page=1&pageSize=60`);
      if (!res.ok || seq !== seqRef.current) return;
      const data = (await res.json()) as { items: PosProduct[] };
      if (seq === seqRef.current) setProducts(data.items);
    } catch {
      // ignore offline
    }
  }

  useEffect(() => {
    void search("");
  }, []);

  return (
    <div className="fixed inset-0 z-40 bg-[#f0f0f0]">
      <OfficeTxnPanel
        initialType="GOODS_RECEIPT"
        products={products}
        menus={menus}
        staffLabel={staffLabel}
        onSearch={search}
        onClose={() => router.push("/")}
      />
    </div>
  );
}
