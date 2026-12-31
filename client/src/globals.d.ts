declare module "*.css";

// three.js r186 と addons の束。globalThis.THREE を置く。
declare module "*/three-bundle.js";

// Museの部屋の脚本。get_state を定期取得して
// 住人を動かし、壁紙を切り替えたときに止めるための取っ手を返す。
declare module "*/room.js" {
  export interface RoomPollState {
    working: boolean;
    activeCount: number;
    onAt: number;
    lastStartAt: number;
    serverNow: number;
    pendingInstructions?: number;
    workingInstructions?: number;
  }
  export function startRoom(
    pollState: () => Promise<RoomPollState>,
    opts?: {
      canvas?: HTMLCanvasElement;
      background?: boolean;
      animations?: boolean;
      onState?: (state: RoomPollState) => void;
      onError?: (message: string) => void;
    },
  ): { stop: () => void };
}
// 型の無い部品（色分け）
declare module "monaco-editor/esm/vs/editor/browser/*";
declare module "monaco-editor/esm/vs/editor/contrib/*";
declare module "monaco-editor/esm/vs/basic-languages/*";
