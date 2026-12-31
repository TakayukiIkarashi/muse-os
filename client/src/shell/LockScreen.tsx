import { LockIcon } from "../ui/icons";

export function LockScreen() {
  return (
    <main className="lock-screen">
      <LockIcon size={40} />
      <h1>ロックされています</h1>
      <p>この画面は持ち主だけが使えます。</p>
    </main>
  );
}
