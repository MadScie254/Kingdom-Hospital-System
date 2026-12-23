import type { ReactNode } from "react";
import { HomeLogo } from "@/components/logo";

/** The hospital's photo as an iris inside two rings: the website's signature, carried into sign in. Decorative. */
export function Iris() {
  return (
    <div className="relative mx-auto aspect-square w-full max-w-[22rem]" aria-hidden="true">
      <span className="absolute inset-0 rounded-full border border-brand/20" />
      <span className="absolute inset-[8%] rounded-full border border-dashed border-brand/25" />
      <span className="iris absolute inset-[17%]">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/images/home/grounds.webp" alt="" width={900} height={900} loading="lazy" />
      </span>
    </div>
  );
}

/** Two rounded panels: what this is on the left (wide screens only), the form on the right. */
export function AuthSplit({ aside, children }: { aside: ReactNode; children: ReactNode }) {
  return (
    <main className="grid min-h-screen gap-3 bg-white p-2 sm:p-3 lg:grid-cols-[1.05fr_1fr]">
      <section className="sky-wash hidden flex-col justify-between gap-8 rounded-[28px] border border-line-2 p-10 lg:flex">
        <HomeLogo height={60} className="self-start" />
        {aside}
        <p className="text-xs text-muted">Kingdom Faith Based Hospital, Webuye</p>
      </section>
      <section className="max-lg:sky-wash flex items-center justify-center rounded-[28px] py-6 lg:py-10">
        <div className="w-full max-w-[460px] px-3 sm:px-6">
          <div className="max-lg:card max-lg:p-6 max-lg:sm:p-8">
            <div className="mb-6 lg:hidden"><HomeLogo height={52} /></div>
            {children}
          </div>
        </div>
      </section>
    </main>
  );
}

/** One card on the sky wash, for the short password pages. */
export function AuthCard({ children }: { children: ReactNode }) {
  return (
    <main className="sky-wash grid min-h-screen place-items-center p-4">
      <div className="card w-full max-w-[420px] p-7 sm:p-9">
        <HomeLogo height={52} />
        {children}
      </div>
    </main>
  );
}
