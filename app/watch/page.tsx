import type { Metadata } from "next";
import { Watch } from "@/components/duty/watch";

export const metadata: Metadata = { title: "Entrance screen" };

export default function Page() {
  return <Watch />;
}
