import { isNewCrmEnabled } from "@/lib/features/newCrm";
import CrmNewUiSwitch from "./page.client";

export const dynamic = "force-dynamic";

export default function CrmPage() {
  return <CrmNewUiSwitch newCrm={isNewCrmEnabled()} />;
}
