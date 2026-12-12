import { useCallback, useEffect, useMemo, useState } from "react";
import { format, subDays } from "date-fns";
import { AlertTriangle, Loader2, Pencil } from "lucide-react";
import { toast } from "sonner";

import { ReservationForm, type ReservationFormData } from "@/components/ReservationForm";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { supabase } from "@/integrations/supabase/client";
import {
  buildReservationUpdate,
  storedVisitDateTime,
  type PaymentDetailLike,
} from "@/lib/reservationUpdate";
import { canonicalRoomName } from "@/lib/storeRooms";
import { toExtTime } from "@/lib/timeFormat";
import { cn } from "@/lib/utils";

// 予約一覧のカードから「その場で」開く予約の編集シート。
// 予約表（Schedule.tsx）の詳細シートと同じ ReservationForm を使い、日時・セラピスト・ルーム・
// コース・オプション・指名・割引・料金・メモ・顧客名・電話番号を、予約表へ移らずに直せる。
// 保存は buildReservationUpdate（@/lib/reservationUpdate）で列をまとめ、料金はマスタから出し直す。
// 保存できたら onSaved を呼び、予約一覧（useReservationInbox）を取り直してもらう。

const EDITABLE_STATUSES = ["confirmed", "hold", "completed", "cancelled"] as const;

const STATUS_LABELS: Record<string, string> = {
  confirmed: "確定",
  hold: "保留",
  completed: "完了",
  cancelled: "キャンセル",
  pending: "確定前",
  sms_waiting: "SMS返信待ち",
};

interface EditableReservation {
  id: string;
  store_id: string | null;
  cast_id: string | null;
  customer_name: string;
  customer_phone: string;
  customer_email: string | null;
  nomination_type: string | null;
  reservation_date: string;
  start_time: string;
  duration: number;
  room: string | null;
  course_type: string | null;
  course_name: string | null;
  options: string[] | null;
  free_service_minutes: number | null;
  discount_ids: string[] | null;
  discount: number | null;
  price: number | null;
  payment_method: string | null;
  payment_fee: number | null;
  payment_details: PaymentDetailLike[] | null;
  notes: string | null;
  status: string;
  booking_origin: string | null;
}

const RESERVATION_COLUMNS =
  "id, store_id, cast_id, customer_name, customer_phone, customer_email, nomination_type, reservation_date, start_time, duration, room, course_type, course_name, options, free_service_minutes, discount_ids, discount, price, payment_method, payment_fee, payment_details, notes, status, booking_origin";

interface CastRow {
  id: string;
  name: string;
  store_id: string;
  is_active: boolean;
}

interface RoomRow {
  id: string;
  name: string;
  address: string | null;
  store_id: string;
}

interface DiscountRow {
  id: string;
  name: string;
  discount_type: "fixed" | "percentage";
  discount_value: number;
  store_id: string;
}

interface BackRateRow {
  id: string;
  course_type: string;
  duration: number;
  customer_price: number;
  therapist_back: number;
  store_id?: string | null;
}

interface OptionRateRow {
  id: string;
  option_name: string;
  customer_price: number;
  therapist_back: number;
  extension_minutes?: number | null;
  store_id?: string | null;
}

interface NominationRateRow {
  id: string;
  nomination_type: string;
  customer_price: number;
  therapist_back: number | null;
  store_id?: string | null;
}

interface Masters {
  casts: CastRow[];
  rooms: RoomRow[];
  backRates: BackRateRow[];
  optionRates: OptionRateRow[];
  nominationRates: NominationRateRow[];
  discounts: DiscountRow[];
}

const EMPTY_MASTERS: Masters = {
  casts: [],
  rooms: [],
  backRates: [],
  optionRates: [],
  nominationRates: [],
  discounts: [],
};

/** 店舗のマスタだけに絞る（旧「全力」のマスタと混ざらないように） */
function forStore<T extends { store_id?: string | null }>(
  items: T[],
  storeId: string | null,
): T[] {
  if (!storeId) return items;
  return items.filter((item) => !item.store_id || item.store_id === storeId);
}

function emptyFormData(): ReservationFormData {
  return {
    cast_id: "",
    customer_name: "",
    customer_phone: "",
    customer_email: "",
    nomination_type: "none",
    reservation_date: new Date(),
    start_time: "12:00",
    end_time: "",
    duration: 80,
    room: "",
    course_type: "艶華",
    course_name: "",
    selectedOptions: [],
    discount_ids: [],
    discount: 0,
    price: 0,
    payment_method: "cash",
    payment_fee: 0,
    payment_details: null,
    reservation_method: "staff",
    notes: "",
    free_service_minutes: null,
  };
}

/** 予約行を ReservationForm の形へ展開する（Schedule.tsx の startEdit と同じ） */
function toFormData(reservation: EditableReservation): ReservationFormData {
  const storedDate = new Date(`${reservation.reservation_date}T00:00:00`);
  const displayTime = toExtTime(reservation.start_time);
  // 06:00 未満の時刻は翌日扱い（24時間超）で表示するので、日付は前日に戻す
  const displayDate =
    displayTime !== reservation.start_time.slice(0, 5)
      ? subDays(storedDate, 1)
      : storedDate;
  return {
    cast_id: reservation.cast_id ?? "",
    customer_name: reservation.customer_name,
    customer_phone: reservation.customer_phone,
    customer_email: reservation.customer_email ?? "",
    nomination_type: reservation.nomination_type ?? "none",
    reservation_date: displayDate,
    start_time: displayTime,
    end_time: "",
    duration: reservation.duration,
    room: reservation.room ?? "",
    course_type: reservation.course_type ?? "艶華",
    course_name: reservation.course_name ?? "",
    selectedOptions: reservation.options ?? [],
    free_service_minutes: reservation.free_service_minutes ?? null,
    discount_ids: reservation.discount_ids ?? [],
    discount: reservation.discount ?? 0,
    price: reservation.price ?? 0,
    payment_method: reservation.payment_method ?? "cash",
    payment_fee: reservation.payment_fee ?? 0,
    payment_details: reservation.payment_details ?? null,
    reservation_method: "staff",
    notes: reservation.notes ?? "",
  };
}

export interface ReservationEditSheetProps {
  /** 編集する予約の reservations.id（null なら閉じている） */
  reservationId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 保存できたときに呼ぶ（予約一覧を取り直す） */
  onSaved?: () => void;
}

export function ReservationEditSheet({
  reservationId,
  open,
  onOpenChange,
  onSaved,
}: ReservationEditSheetProps) {
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reservation, setReservation] = useState<EditableReservation | null>(
    null,
  );
  const [masters, setMasters] = useState<Masters>(EMPTY_MASTERS);
  const [formData, setFormData] = useState<ReservationFormData>(() =>
    emptyFormData(),
  );
  const [status, setStatus] = useState("confirmed");
  /** 選択中のセラピスト・日付のシフトのルーム（決まっていなければ null） */
  const [shiftRoom, setShiftRoom] = useState<string | null>(null);

  const loadReservation = useCallback(async () => {
    if (!reservationId) return;
    setLoading(true);
    setLoadError(null);
    setReservation(null);
    try {
      const [reservationResult, castResult, roomResult, backResult, optionResult, nominationResult, discountResult] =
        await Promise.all([
          supabase
            .from("reservations")
            .select(RESERVATION_COLUMNS)
            .eq("id", reservationId)
            .maybeSingle(),
          supabase
            .from("casts")
            .select("id, name, store_id, is_active")
            .order("name"),
          supabase
            .from("rooms")
            .select("id, name, address, store_id")
            .eq("is_active", true)
            .order("name"),
          supabase.from("back_rates").select("*").order("display_order"),
          supabase.from("option_rates").select("*").order("display_order"),
          supabase.from("nomination_rates").select("*"),
          supabase
            .from("discounts")
            .select("id, name, discount_type, discount_value, store_id")
            .eq("is_active", true)
            .order("name"),
        ]);

      if (reservationResult.error) throw reservationResult.error;
      const row = reservationResult.data as unknown as EditableReservation | null;
      if (!row) {
        setLoadError("この予約が見つかりませんでした。一覧を再読み込みしてください。");
        return;
      }
      setReservation(row);
      setStatus(row.status);
      setFormData(toFormData(row));
      setMasters({
        casts: (castResult.data ?? []) as unknown as CastRow[],
        rooms: (roomResult.data ?? []) as unknown as RoomRow[],
        backRates: (backResult.data ?? []) as unknown as Masters["backRates"],
        optionRates: (optionResult.data ?? []) as unknown as Masters["optionRates"],
        nominationRates: (nominationResult.data ??
          []) as unknown as Masters["nominationRates"],
        discounts: (discountResult.data ?? []) as unknown as DiscountRow[],
      });
    } catch (error) {
      console.error("Failed to load reservation for editing", error);
      setLoadError("予約を読み込めませんでした。時間をおいてもう一度お試しください。");
    } finally {
      setLoading(false);
    }
  }, [reservationId]);

  useEffect(() => {
    if (!open || !reservationId) return;
    void loadReservation();
  }, [loadReservation, open, reservationId]);

  // セラピスト・日付を変えたら、その日のシフトのルームを確かめて注意を出す（保存は妨げない）
  useEffect(() => {
    if (!open || !reservation) return;
    const castId = formData.cast_id;
    if (!castId) {
      setShiftRoom(null);
      return;
    }
    let active = true;
    const dateKey = format(formData.reservation_date, "yyyy-MM-dd");
    supabase
      .from("shifts")
      .select("room")
      .eq("cast_id", castId)
      .eq("shift_date", dateKey)
      .then(({ data, error }) => {
        if (!active || error) return;
        const rooms = [
          ...new Set(
            (data ?? [])
              .map((shift) => canonicalRoomName(shift.room))
              .filter((room): room is string => Boolean(room)),
          ),
        ];
        setShiftRoom(rooms.length === 1 ? rooms[0] : null);
      });
    return () => {
      active = false;
    };
  }, [formData.cast_id, formData.reservation_date, open, reservation]);

  const storeId = reservation?.store_id ?? null;
  const casts = useMemo(
    () =>
      forStore(
        masters.casts.filter(
          (cast) => cast.is_active || cast.id === reservation?.cast_id,
        ),
        storeId,
      ).map((cast) => ({ id: cast.id, name: cast.name })),
    [masters.casts, reservation?.cast_id, storeId],
  );
  const rooms = useMemo(
    () => forStore(masters.rooms, storeId),
    [masters.rooms, storeId],
  );
  const backRates = useMemo(
    () => forStore(masters.backRates, storeId),
    [masters.backRates, storeId],
  );
  const optionRates = useMemo(
    () => forStore(masters.optionRates, storeId),
    [masters.optionRates, storeId],
  );
  const nominationRates = useMemo(
    () => forStore(masters.nominationRates, storeId),
    [masters.nominationRates, storeId],
  );
  const discounts = useMemo(
    () => forStore(masters.discounts, storeId),
    [masters.discounts, storeId],
  );

  const statusOptions = useMemo(() => {
    const options: { value: string; label: string }[] = EDITABLE_STATUSES.map(
      (value) => ({ value, label: STATUS_LABELS[value] ?? value }),
    );
    if (reservation && !options.some((option) => option.value === reservation.status)) {
      options.push({
        value: reservation.status,
        label: STATUS_LABELS[reservation.status] ?? reservation.status,
      });
    }
    return options;
  }, [reservation]);

  const handleSave = async (submitted: ReservationFormData) => {
    if (!reservation || saving) return;
    setSaving(true);
    try {
      const room =
        submitted.room ||
        shiftRoom ||
        null;
      const stored = storedVisitDateTime(
        format(submitted.reservation_date, "yyyy-MM-dd"),
        submitted.start_time,
      );
      const update = buildReservationUpdate(
        {
          ...submitted,
          room: submitted.room,
        },
        {
          masters: {
            backRates,
            optionRates,
            nominationRates,
          },
          dateKey: stored.dateKey,
          time: stored.time,
          room,
          status,
        },
      );
      const { error } = await supabase
        .from("reservations")
        .update(update)
        .eq("id", reservation.id);
      if (error) throw error;
      toast.success("予約を更新しました");
      onSaved?.();
      onOpenChange(false);
    } catch (error) {
      console.error("Failed to update reservation from the inbox", error);
      toast.error("予約の更新に失敗しました");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2 pr-8 text-left">
            <Pencil className="h-4 w-4 shrink-0" />
            予約を編集
          </SheetTitle>
          {reservation ? (
            <p className="text-left text-sm text-muted-foreground">
              {reservation.customer_name} 様
            </p>
          ) : null}
          <SheetDescription className="sr-only">
            予約の日時・セラピスト・ルーム・コース・料金などを編集します
          </SheetDescription>
        </SheetHeader>

        <div className="mt-4 space-y-4">
          {loading ? (
            <div className="grid min-h-40 place-items-center text-sm text-muted-foreground">
              <span className="flex items-center gap-2">
                <Loader2 className="h-5 w-5 animate-spin text-primary" />
                予約を読み込み中...
              </span>
            </div>
          ) : loadError ? (
            <div className="space-y-3 rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">
              <p className="flex items-start gap-2 font-semibold">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                {loadError}
              </p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void loadReservation()}
                >
                  再試行
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => onOpenChange(false)}
                >
                  閉じる
                </Button>
              </div>
            </div>
          ) : reservation ? (
            <>
              <div>
                <Label>ステータス</Label>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {statusOptions.map((option) => {
                    const on = status === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() => setStatus(option.value)}
                        className={cn(
                          "rounded-lg border-2 px-3 py-2 text-xs font-semibold transition-colors sm:text-sm",
                          on
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-background hover:bg-muted",
                        )}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
                {reservation.booking_origin === "web_form" ||
                reservation.booking_origin === "cast_form" ? (
                  <p className="mt-1.5 text-[11px] text-muted-foreground">
                    確定に変えると、お客様に確定SMSが送られる場合があります。
                  </p>
                ) : null}
              </div>

              <ReservationForm
                formData={formData}
                setFormData={(data) => setFormData(data)}
                casts={casts}
                rooms={rooms}
                shiftRoom={shiftRoom}
                backRates={backRates}
                optionRates={optionRates}
                nominationRates={nominationRates}
                discounts={discounts}
                storeId={storeId ?? undefined}
                onSubmit={handleSave}
                submitLabel={saving ? "保存中…" : "変更を保存"}
              />

              <Button
                type="button"
                variant="outline"
                className="w-full"
                onClick={() => onOpenChange(false)}
              >
                編集をやめる
              </Button>
            </>
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}
