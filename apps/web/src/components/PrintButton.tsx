"use client";

export function PrintButton({ documentTitle }: { documentTitle?: string }) {
  function handlePrint() {
    if (!documentTitle) {
      window.print();
      return;
    }
    const prevTitle = document.title;
    document.title = documentTitle;
    const restore = () => {
      document.title = prevTitle;
      window.removeEventListener("afterprint", restore);
    };
    window.addEventListener("afterprint", restore);
    window.print();
    setTimeout(restore, 2000);
  }

  return (
    <button
      type="button"
      onClick={handlePrint}
      className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 print:hidden"
    >
      Print Invoice / Save PDF
    </button>
  );
}
