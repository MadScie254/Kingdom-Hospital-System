import type { Metadata } from "next";
import { Phone } from "@/components/duty/phone";

export const metadata: Metadata = { title: "Check in" };

export default function Page() {
  return <Phone />;
}
