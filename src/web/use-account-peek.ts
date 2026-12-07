// The hook over account-peek.ts: which row's card is showing.
import { useEffect, useRef, useState } from "react";
import { createAccountPeek, type AccountPeekControl } from "./account-peek";

export function useAccountPeek(): AccountPeekControl & { peekNum: number | null } {
  const [peekNum, setPeekNum] = useState<number | null>(null);
  const control = useRef<AccountPeekControl | null>(null);
  control.current ??= createAccountPeek(setPeekNum);
  useEffect(() => () => control.current?.dispose(), []);
  return { peekNum, ...control.current };
}
