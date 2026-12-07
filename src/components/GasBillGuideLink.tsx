import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/**
 * 月別清算のガス代の行の「明細の見方↗︎」。
 * ガス会社（smsi.jp）の明細のどこを入れるか（合計金額＝当月引き落とし額）を画像で出す。
 */
export function GasBillGuideLink() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="ml-2 text-xs font-medium text-primary underline underline-offset-2 hover:opacity-80"
        onClick={() => setOpen(true)}
      >
        明細の見方↗︎
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
          <DialogHeader>
            <DialogTitle>ガス代の明細の見方</DialogTitle>
            <DialogDescription>
              赤く囲んだ「合計金額」が、その月の引き落とし額です。この金額を入れてください。
            </DialogDescription>
          </DialogHeader>
          <img
            src="/guides/gas-bill-how-to-read.png"
            alt="ガス代の明細。合計金額の行を赤く囲み「当月引き落とし額」と注釈"
            className="w-full rounded-md border"
            loading="lazy"
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
