import Link from "next/link";
import { ArrowRight, CloudUpload, Plus, Printer, QrCode } from "lucide-react";
import { getLanguage, getTranslator } from "@/i18n/server";
import { getAuthenticatedAdminUser } from "@/lib/auth/session";
import Solutions, { LandingHeader } from "./Solutions";

const highlights = [
  {
    label: "Team uploads",
    detail: "Sorted by session or location",
    icon: CloudUpload,
  },
  {
    label: "QR galleries",
    detail: "Guests scan and open in a browser",
    icon: QrCode,
  },
  {
    label: "On-site prints",
    detail: "Send picks to the print queue",
    icon: Printer,
  },
] as const;

const steps = [
  {
    number: "01",
    icon: CloudUpload,
    title: "Bring the shoot together",
    copy: "Create a project for the event. Upload photos from your team and sort them into folders by session or location.",
  },
  {
    number: "02",
    icon: QrCode,
    title: "Publish your picks",
    copy: "Choose a cover, publish selected photos and display the gallery QR code at the venue. Guests can scan it with their phones.",
  },
  {
    number: "03",
    icon: Printer,
    title: "Hand over the photos",
    copy: "Offer downloads from the gallery or send selected shots to the on-site print queue for guests to take home.",
  },
] as const;

const questions = [
  [
    "Do guests need an account?",
    "No. Guests can open a published gallery in their browser using a link or QR code. If you set a password, share it with them separately.",
  ],
  [
    "Can I keep some photos private?",
    "Yes. Publish only the images you want guests to see. You can also hide folders, protect an album with a password and watermark previews.",
  ],
  [
    "Can guests add their own photos?",
    "Yes. Enable customer uploads for a folder and share its upload link. You can review submissions before publishing them.",
  ],
  [
    "How do I get an invite?",
    "Email info@filmstein.com with the kind of events you shoot. Once you receive a code, choose “Register with invite” to set up your account.",
  ],
] as const;

export default async function Home() {
  const tr = await getTranslator();
  const { locale } = await getLanguage();
  const adminUser = await getAuthenticatedAdminUser();
  const isAuthenticated = Boolean(adminUser);
  const action = isAuthenticated
    ? "/dashboard"
    : "mailto:info@filmstein.com?subject=Snapflare%20invite";
  const label = tr(isAuthenticated ? "Open dashboard" : "Request an invite");
  const headerCtaLabel = tr(isAuthenticated ? "Dashboard" : "Request an invite");

  return (
    <div className="min-h-dvh bg-gallery-paper text-gallery-ink">
      <a
        href="#intro"
        className="fixed top-3 left-3 z-[100] -translate-y-24 rounded-md bg-gallery-surface px-4 py-2.5 text-xs font-medium text-gallery-ink shadow-float ring-1 ring-gallery-line transition-transform focus:translate-y-0"
      >
        {tr("Skip to content")}
      </a>

      <LandingHeader
        isAuthenticated={isAuthenticated}
        ctaHref={action}
        ctaLabel={headerCtaLabel}
      />

      <main>
        {/* Hero */}
        <section
          id="intro"
          aria-labelledby="hero-title"
          className="relative overflow-hidden bg-gallery-paper pt-[calc(var(--gallery-header)+2.25rem)] pb-10 sm:pt-[calc(var(--gallery-header)+3.5rem)] sm:pb-14"
        >
          <div className="hero-glow pointer-events-none absolute inset-x-0 top-0 h-[620px]" aria-hidden="true" />
          <div className="landing-container relative">
            <div className="mx-auto max-w-4xl text-center">
              <h1
                id="hero-title"
                className={
                  locale === "zh"
                    ? "text-[clamp(2.4rem,6.4vw,4.5rem)] font-semibold leading-[1.12] tracking-[-0.02em] text-balance text-gallery-ink"
                    : "text-[clamp(2.45rem,7vw,5rem)] font-semibold leading-[1.01] tracking-[-0.04em] text-balance text-gallery-ink"
                }
              >
                {locale === "zh" ? (
                  <>
                    现场拍摄，<span className="text-tech-blue">即时交付。</span>
                  </>
                ) : locale === "de" ? (
                  <>
                    Fotos teilen,{" "}
                    <span className="text-tech-blue">noch vor dem Abschied.</span>
                  </>
                ) : (
                  <>
                    Deliver photos{" "}
                    <span className="text-tech-blue">before guests head home.</span>
                  </>
                )}
              </h1>
              <p className="mx-auto mt-5 max-w-xl text-base leading-7 text-gallery-stone text-pretty sm:text-lg sm:leading-8">
                {tr(
                  "Publish a gallery, share it by QR code and print on site while the event is still in full swing.",
                )}
              </p>
              <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
                <Link href={action} className="landing-button">
                  {label}
                  <ArrowRight size={16} strokeWidth={1.7} aria-hidden="true" />
                </Link>
                <a href="#solutions" className="landing-button-ghost">
                  {tr("Explore solutions")}
                  <ArrowRight size={16} strokeWidth={1.7} aria-hidden="true" />
                </a>
              </div>
            </div>

            <figure className="hero-frame relative m-0 mt-10 overflow-hidden rounded-lg bg-gallery-night sm:mt-12">
              <img
                src="/landing/gallery/hero.webp"
                alt={tr(
                  "An event photographer and a guest looking at photos together on her phone",
                )}
                className="aspect-[4/3] w-full object-cover object-[64%_center] sm:aspect-[2/1] lg:aspect-[5/2]"
                fetchPriority="high"
                decoding="async"
              />
              <div className="hero-shade pointer-events-none absolute inset-0" aria-hidden="true" />
            </figure>

            <ul className="relative mx-auto -mt-8 grid max-w-4xl grid-cols-3 divide-x divide-gallery-line rounded-lg border border-gallery-line bg-gallery-surface/95 shadow-float backdrop-blur-xl sm:-mt-10">
              {highlights.map(({ label: itemLabel, detail, icon: Icon }) => (
                <li
                  key={itemLabel}
                  className="flex min-w-0 flex-col items-center gap-2 px-2.5 py-4 text-center sm:flex-row sm:gap-3 sm:px-5 sm:text-left"
                >
                  <span className="grid size-9 shrink-0 place-items-center rounded-sm bg-tech-blue-soft text-tech-blue">
                    <Icon size={18} strokeWidth={1.6} aria-hidden="true" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-semibold text-gallery-ink sm:text-sm">
                      {tr(itemLabel)}
                    </span>
                    <span className="hidden text-[13px] leading-5 text-gallery-stone md:block">
                      {tr(detail)}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Solutions */}
        <Solutions />

        {/* Workflow */}
        <section
          id="workflow"
          aria-labelledby="workflow-title"
          className="scroll-mt-20 bg-gallery-paper pb-10 sm:pb-14"
        >
          <div className="landing-container">
            <div className="night-panel relative overflow-hidden rounded-lg p-6 text-gallery-surface sm:p-10 lg:p-12">
              <h2
                id="workflow-title"
                className="relative max-w-xl text-[clamp(1.875rem,4.4vw,3.15rem)] font-semibold leading-[1.06] tracking-[-0.035em] text-balance"
              >
                {tr("From camera to guest")}
              </h2>
              <ol className="relative mt-8 grid gap-6 md:grid-cols-3 md:gap-0 lg:mt-10">
                {steps.map(({ number, icon: Icon, title, copy }, idx) => (
                  <li
                    key={number}
                    className={`border-t border-gallery-dark-line pt-5 md:pr-8 ${
                      idx > 0 ? "md:border-l md:pl-8" : ""
                    } md:last:pr-0`}
                  >
                    <div className="mb-5 flex items-center justify-between">
                      <span className="grid size-10 place-items-center rounded-md border border-gallery-dark-line bg-white/[0.08]">
                        <Icon size={19} strokeWidth={1.5} aria-hidden="true" />
                      </span>
                      <span className="text-sm font-medium text-white/45 tabular-nums">
                        {number}
                      </span>
                    </div>
                    <h3 className="text-lg font-semibold leading-tight tracking-[-0.02em] sm:text-xl">
                      {tr(title)}
                    </h3>
                    <p className="mt-2 max-w-sm text-sm leading-6 text-white/75 text-pretty">
                      {tr(copy)}
                    </p>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section
          id="faq"
          aria-labelledby="faq-title"
          className="scroll-mt-20 bg-gallery-paper pb-10 sm:pb-14"
        >
          <div className="landing-container grid gap-6 md:grid-cols-[0.8fr_2fr] md:gap-10">
            <div>
              <h2
                id="faq-title"
                className="max-w-md text-[clamp(1.875rem,4.4vw,3.15rem)] font-semibold leading-[1.06] tracking-[-0.035em] text-balance text-gallery-ink"
              >
                {tr("Common questions")}
              </h2>
            </div>
            <div className="border-t border-gallery-line">
              {questions.map(([q, a]) => (
                <details key={q} className="group border-b border-gallery-line">
                  <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 py-3 text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-tech-blue [&::-webkit-details-marker]:hidden">
                    <span className="text-base font-medium leading-snug tracking-[-0.01em] text-gallery-ink sm:text-lg">
                      {tr(q)}
                    </span>
                    <Plus
                      className="shrink-0 text-gallery-stone transition-transform duration-200 group-open:rotate-45"
                      size={20}
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                  </summary>
                  <p className="max-w-2xl pt-1 pb-5 text-sm leading-6 text-gallery-stone text-pretty">
                    {tr(a)}
                  </p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* Closing CTA */}
        <section className="bg-gallery-paper pb-12 sm:pb-16">
          <div className="landing-container">
            <div className="closing-panel rounded-lg border border-gallery-line px-6 py-10 text-center sm:py-14">
              <h2 className="text-[clamp(1.875rem,4.4vw,3.15rem)] font-semibold leading-[1.06] tracking-[-0.035em] text-balance text-gallery-ink">
                {tr("Planning your next shoot?")}
              </h2>
              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                <Link href={action} className="landing-button">
                  {label}
                  <ArrowRight size={16} strokeWidth={1.7} aria-hidden="true" />
                </Link>
                {!isAuthenticated ? (
                  <Link href="/login?mode=register" className="landing-button-ghost">
                    {tr("Register with invite")}
                    <ArrowRight size={16} strokeWidth={1.7} aria-hidden="true" />
                  </Link>
                ) : null}
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
