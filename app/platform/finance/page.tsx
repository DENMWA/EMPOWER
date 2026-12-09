import { PlatformGate } from "@/components/platform/PlatformGate";
import { FinanceWorkspace } from "@/components/platform/FinanceWorkspace";

export default function PlatformFinancePage() {
  return <PlatformGate><FinanceWorkspace /></PlatformGate>;
}
