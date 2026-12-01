import { pageMetadata } from "@/lib/seo";
import Pricing from "@/components/reelform/pricing";
export const metadata = pageMetadata({
  title: "Plans & credits",
  description: "Reelform is closing. Purchases are closed.",
  path: "/pricing",
});
export default function PricingPage() {
  return <Pricing />;
}
