import type { TravelItem } from "@/types/calendar";

/** 電車の変更提案（issue #1990）。時刻はすべて ISO 8601。 */
export type DepartureTrainDto = {
  /** 「閉じる」を端末に覚えるためのキー（移動と記録の開始の組） */
  key: string;
  travel: TravelItem;
  status: "late" | "early";
  /** 移動の記録を始めた時刻 */
  leftAt: string;
  /** この時刻以降はカードを出さない */
  expiresAt: string;
  /** 駅に着く見込み */
  readyAt: string;
  walkMinutes: number;
  originStation: string;
  destinationStation: string;
  planned: { depart: string; arrive: string };
  candidate: { trainId: string; label: string; depart: string; arrive: string } | null;
};
