// 状態の読み込み。上の帯は 30 秒ごと、「システム」は前に出ている間だけ短い間隔で読む。
import { useQuery } from "@tanstack/react-query";
import { api, call } from "../../api";

export const STATUS_KEY = ["status"] as const;

export function useStatus(interval: number | false) {
  return useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => call(api.getSystemStatus({})),
    refetchInterval: interval,
  });
}
