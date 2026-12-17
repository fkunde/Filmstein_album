"use client";

import { useTranslator, LanguagePicker } from "@/i18n/client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  Aperture,
  ArrowRight,
  Backpack,
  Camera,
  ChevronDown,
  ChevronRight,
  CloudUpload,
  Globe2,
  GraduationCap,
  Heart,
  Medal,
  Megaphone,
  Menu,
  Mountain,
  PartyPopper,
  Printer,
  QrCode,
  ShieldCheck,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import SnapflareLogo from "@/components/SnapflareLogo";

type Solution = {
  slug: string;
  name: string;
  group: "industry" | "workflow";
  icon: LucideIcon;
  summary: string;
  detail: string;
  image: string;
};

export const industries: Solution[] = [
  {
    slug: "events",
    name: "Conferences",
    group: "industry",
    icon: Aperture,
    summary: "Share highlights while the event is live.",
    detail:
      "Group keynotes, headshots and the reception into separate albums. Display one QR code at check-in and publish highlights as each session wraps.",
    image: "/landing/gallery/conferences.webp",
  },
  {
    slug: "sports",
    name: "Sports",
    group: "industry",
    icon: Medal,
    summary: "Organize race days and tournaments.",
    detail:
      "Create a folder for each race or match. Have your team upload from different positions and publish the best shots for athletes and supporters.",
    image: "/landing/gallery/sports.webp",
  },
  {
    slug: "schools",
    name: "School portraits",
    group: "industry",
    icon: GraduationCap,
    summary: "Protect class and graduation photos.",
    detail:
      "Separate sessions by class, set a password for each album and send the relevant password to families. Watermark previews before sharing.",
    image: "/landing/gallery/schools.webp",
  },
  {
    slug: "trips",
    name: "Field trips",
    group: "industry",
    icon: Backpack,
    summary: "Collect photos from every stop.",
    detail:
      "Set up a folder for each stop and give group leaders an upload link. Review their submissions and publish selected photos in a password-protected gallery.",
    image: "/landing/gallery/trips.webp",
  },
  {
    slug: "teams",
    name: "Company culture",
    group: "industry",
    icon: Users,
    summary: "Bring team portraits and offsites together.",
    detail:
      "Collect headshots, group photos and candid moments in one project. Share the approved album with the internal team behind a password.",
    image: "/landing/gallery/teams.webp",
  },
  {
    slug: "weddings",
    name: "Weddings",
    group: "industry",
    icon: Heart,
    summary: "Show ceremony photos at the reception.",
    detail:
      "Publish a first look before dinner. Let guests contribute their own shots through an upload link and keep the couple’s private portraits in a separate protected album.",
    image: "/landing/gallery/weddings.webp",
  },
  {
    slug: "brands",
    name: "Brand activations",
    group: "industry",
    icon: Megaphone,
    summary: "Turn booth portraits into take-home prints.",
    detail:
      "Set a campaign cover and display a QR code beside the photo booth. Queue selected portraits for printing while visitors browse the gallery.",
    image: "/landing/gallery/brands.webp",
  },
  {
    slug: "travel",
    name: "Travel",
    group: "industry",
    icon: Mountain,
    summary: "Deliver each tour as its own gallery.",
    detail:
      "Use a separate project for each tour group. Organize images by destination and send travelers a single gallery link at the end of their trip.",
    image: "/landing/gallery/travel.webp",
  },
  {
    slug: "parties",
    name: "Celebrations",
    group: "industry",
    icon: PartyPopper,
    summary: "Mix guest uploads with professional shots.",
    detail:
      "Share an upload link at the party. Keep guest contributions in their own folder and review them before adding them to the published collection.",
    image: "/landing/gallery/parties.webp",
  },
  {
    slug: "studios",
    name: "Studio sessions",
    group: "industry",
    icon: Camera,
    summary: "Give clients a private place to review.",
    detail:
      "Organize portraits by look, watermark the previews and share a password-protected album. Publish the final edits in a dedicated folder.",
    image: "/landing/gallery/studios.webp",
  },
];

export const tools: Solution[] = [
  {
    slug: "galleries",
    name: "QR galleries",
    group: "workflow",
    icon: QrCode,
    summary: "Open a gallery with a single scan.",
    detail:
      "Choose a cover and publish your selection. Show the gallery QR code at the venue so guests can browse on their phones without creating an account.",
    image: "/landing/gallery/galleries.webp",
  },
  {
    slug: "uploads",
    name: "Guest uploads",
    group: "workflow",
    icon: CloudUpload,
    summary: "Collect contributions by link.",
    detail:
      "Enable customer uploads for a folder, then share its upload link. Review submissions before making them visible to other guests.",
    image: "/landing/gallery/uploads.webp",
  },
  {
    slug: "access",
    name: "Privacy controls",
    group: "workflow",
    icon: ShieldCheck,
    summary: "Manage access and watermarks.",
    detail:
      "Decide which shots to publish. Keep working folders hidden, add passwords to private albums and apply a watermark to previews.",
    image: "/landing/gallery/access.webp",
  },
  {
    slug: "prints",
    name: "On-site printing",
    group: "workflow",
    icon: Printer,
    summary: "Manage a live print queue.",
    detail:
      "Send selected photos to a print queue at your event desk. Track the queue while the photography team continues uploading new work.",
    image: "/landing/gallery/prints.webp",
  },
];

const allSolutions = [...industries, ...tools];

export function LandingHeader({
  isAuthenticated,
  ctaHref,
  ctaLabel,
}: {
  isAuthenticated: boolean;
  ctaHref: string;
  ctaLabel: string;
}) {
  const tr = useTranslator();
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen]);

  const closeSolutions = () => menuRef.current?.hidePopover();
  const solid = scrolled || mobileOpen || menuOpen;

  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 transition-colors duration-200 ${
        solid
          ? "border-b border-gallery-line bg-gallery-paper/90 text-gallery-ink backdrop-blur-xl"
          : "border-b border-transparent bg-transparent text-gallery-ink"
      }`}
    >
      <div className="landing-container relative z-10 flex h-16 items-center justify-between gap-4">
        <Link
          href="/"
          aria-label={tr("Snapflare home")}
          className="shrink-0 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-tech-blue"
          onClick={() => setMobileOpen(false)}
        >
          <SnapflareLogo compact markClassName="w-32" />
        </Link>

        <nav
          className="mr-auto ml-4 hidden items-center gap-6 md:flex xl:ml-8 xl:gap-8"
          aria-label={tr("Main")}
        >
          <button
            ref={triggerRef}
            className="flex min-h-11 items-center gap-1.5 text-sm font-medium whitespace-nowrap text-gallery-ink transition-colors hover:text-tech-blue focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-tech-blue"
            type="button"
            aria-controls="solution-menu"
            aria-expanded={menuOpen}
            popoverTarget="solution-menu"
          >
            {tr("Solutions")}
            <ChevronDown
              className={`transition-transform duration-200 ${menuOpen ? "rotate-180" : ""}`}
              size={14}
              strokeWidth={1.6}
              aria-hidden="true"
            />
          </button>
          <a
            className="flex min-h-11 items-center text-sm font-medium whitespace-nowrap text-gallery-ink transition-colors hover:text-tech-blue focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-tech-blue"
            href="#workflow"
          >
            {tr("How it works")}
          </a>
          <a
            className="flex min-h-11 items-center text-sm font-medium whitespace-nowrap text-gallery-ink transition-colors hover:text-tech-blue focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-tech-blue"
            href="#faq"
          >
            {tr("FAQ")}
          </a>
        </nav>

        <div className="hidden shrink-0 items-center gap-4 md:flex">
          <LanguagePicker />
          {!isAuthenticated ? (
            <Link
              className="flex min-h-11 items-center text-sm font-medium whitespace-nowrap text-gallery-ink transition-colors hover:text-tech-blue focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-tech-blue"
              href="/login"
            >
              {tr("Log in")}
            </Link>
          ) : null}
          <Link className="landing-button landing-button-sm group" href={ctaHref}>
            {ctaLabel}
            <ArrowRight
              className="transition-transform duration-150 group-hover:translate-x-0.5"
              size={15}
              strokeWidth={1.7}
              aria-hidden="true"
            />
          </Link>
        </div>

        <div className="flex items-center gap-2.5 md:hidden">
          <LanguagePicker />
          <button
            className="flex min-h-11 min-w-11 items-center justify-center rounded-md border border-gallery-line bg-gallery-surface/80 text-gallery-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-tech-blue"
            type="button"
            aria-label={mobileOpen ? tr("Close menu") : tr("Open menu")}
            aria-expanded={mobileOpen}
            aria-controls="mobile-menu"
            onClick={() => setMobileOpen((open) => !open)}
          >
            {mobileOpen ? (
              <X size={19} strokeWidth={1.6} aria-hidden="true" />
            ) : (
              <Menu size={19} strokeWidth={1.6} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Desktop Solutions mega-popover */}
      <div
        id="solution-menu"
        ref={menuRef}
        popover="auto"
        onToggle={(event) => setMenuOpen(event.currentTarget.matches(":popover-open"))}
        onBlur={(event) => {
          if (
            event.relatedTarget &&
            !event.currentTarget.contains(event.relatedTarget as Node) &&
            event.relatedTarget !== triggerRef.current
          ) {
            menuRef.current?.hidePopover();
          }
        }}
        className="fixed inset-x-0 top-16 bottom-auto z-40 m-0 max-h-[calc(100dvh-4rem)] w-full max-w-none overflow-auto overscroll-contain border-b border-gallery-line bg-gallery-paper px-6 py-8 text-gallery-ink shadow-float sm:px-8 lg:py-10"
      >
        <div className="mx-auto grid max-w-[1480px] gap-8">
          <section aria-labelledby="menu-industry">
            <h3 className="mb-3 text-xs font-medium text-gallery-stone" id="menu-industry">
              {tr("By industry")}
            </h3>
            <div className="grid grid-cols-2 gap-x-5 gap-y-1.5 md:grid-cols-5">
              {industries.map((solution) => {
                const Icon = solution.icon;
                return (
                  <a
                    key={solution.slug}
                    href={`#solution-${solution.slug}`}
                    onClick={closeSolutions}
                    className="group grid min-w-0 grid-cols-[24px_minmax(0,1fr)] items-start gap-3 rounded-md px-3 py-2.5 transition-colors hover:bg-gallery-paper-deep focus-visible:outline-2 focus-visible:outline-tech-blue"
                  >
                    <Icon
                      className="mt-0.5 text-gallery-stone transition-colors group-hover:text-tech-blue"
                      size={19}
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-gallery-ink">{tr(solution.name)}</span>
                      <span className="mt-0.5 block text-xs leading-5 text-gallery-stone">
                        {tr(solution.summary)}
                      </span>
                    </span>
                  </a>
                );
              })}
            </div>
          </section>

          <section aria-labelledby="menu-workflow">
            <h3 className="mb-3 text-xs font-medium text-gallery-stone" id="menu-workflow">
              {tr("By workflow")}
            </h3>
            <div className="grid grid-cols-2 gap-x-5 gap-y-1.5 md:grid-cols-5">
              {tools.map((solution) => {
                const Icon = solution.icon;
                return (
                  <a
                    key={solution.slug}
                    href={`#solution-${solution.slug}`}
                    onClick={closeSolutions}
                    className="group grid min-w-0 grid-cols-[24px_minmax(0,1fr)] items-start gap-3 rounded-md px-3 py-2.5 transition-colors hover:bg-gallery-paper-deep focus-visible:outline-2 focus-visible:outline-tech-blue"
                  >
                    <Icon
                      className="mt-0.5 text-gallery-stone transition-colors group-hover:text-tech-blue"
                      size={19}
                      strokeWidth={1.5}
                      aria-hidden="true"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-gallery-ink">{tr(solution.name)}</span>
                      <span className="mt-0.5 block text-xs leading-5 text-gallery-stone">
                        {tr(solution.summary)}
                      </span>
                    </span>
                  </a>
                );
              })}
              <Link
                href="/solutions/global"
                onClick={closeSolutions}
                className="group grid min-w-0 grid-cols-[24px_minmax(0,1fr)] items-start gap-3 rounded-md px-3 py-2.5 transition-colors hover:bg-gallery-paper-deep focus-visible:outline-2 focus-visible:outline-tech-blue"
              >
                <Globe2
                  className="mt-0.5 text-gallery-stone transition-colors group-hover:text-tech-blue"
                  size={19}
                  strokeWidth={1.5}
                  aria-hidden="true"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-gallery-ink">{tr("Global photography")}</span>
                  <span className="mt-0.5 block text-xs leading-5 text-gallery-stone">
                    {tr("International delivery and GDPR")}
                  </span>
                </span>
              </Link>
            </div>
          </section>
        </div>
      </div>

      {/* Mobile navigation drawer */}
      {mobileOpen ? (
        <div
          id="mobile-menu"
          className="absolute inset-x-0 top-full z-40 h-[calc(100dvh-4rem)] overflow-y-auto overscroll-contain border-t border-gallery-line bg-gallery-paper px-6 pt-5 pb-10 text-gallery-ink sm:px-8 md:hidden"
        >
          <nav className="mx-auto max-w-xl space-y-4" aria-label="Mobile">
            <div className="border-b border-gallery-line pb-4">
              <p className="px-1 pb-2 text-sm font-semibold">{tr("Solutions")}</p>
              {(
                [
                  ["industry", tr("By industry"), industries],
                  ["workflow", tr("By workflow"), tools],
                ] as const
              ).map(([groupKey, title, items]) => (
                <details className="group" key={groupKey}>
                  <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between px-1 text-sm text-gallery-stone">
                    {title}
                    <ChevronDown
                      className="transition-transform group-open:rotate-180"
                      size={16}
                      aria-hidden="true"
                    />
                  </summary>
                  <div className="grid grid-cols-2 gap-x-4 pb-3 pl-1">
                    {items.map((item) => (
                      <a
                        key={item.slug}
                        href={`#solution-${item.slug}`}
                        onClick={() => setMobileOpen(false)}
                        className="flex min-h-10 items-center text-sm text-gallery-ink hover:text-tech-blue"
                      >
                        {tr(item.name)}
                      </a>
                    ))}
                    {groupKey === "workflow" ? (
                      <Link
                        href="/solutions/global"
                        onClick={() => setMobileOpen(false)}
                        className="flex min-h-10 items-center text-sm text-gallery-ink hover:text-tech-blue"
                      >
                        {tr("Global photography")}
                      </Link>
                    ) : null}
                  </div>
                </details>
              ))}
            </div>

            <div className="grid grid-cols-2 gap-y-1 border-b border-gallery-line pb-4">
              <a
                className="flex min-h-11 items-center text-sm font-medium"
                href="#workflow"
                onClick={() => setMobileOpen(false)}
              >
                {tr("How it works")}
              </a>
              <a
                className="flex min-h-11 items-center text-sm font-medium"
                href="#faq"
                onClick={() => setMobileOpen(false)}
              >
                {tr("FAQ")}
              </a>
              {!isAuthenticated ? (
                <>
                  <Link
                    className="flex min-h-11 items-center text-sm font-medium"
                    href="/login"
                    onClick={() => setMobileOpen(false)}
                  >
                    {tr("Log in")}
                  </Link>
                  <Link
                    className="flex min-h-11 items-center text-sm font-medium"
                    href="/login?mode=register"
                    onClick={() => setMobileOpen(false)}
                  >
                    {tr("Register with invite")}
                  </Link>
                </>
              ) : null}
            </div>

            <Link
              href={ctaHref}
              onClick={() => setMobileOpen(false)}
              className="landing-button w-full justify-between"
            >
              <span>{ctaLabel}</span>
              <ArrowRight size={16} strokeWidth={1.7} aria-hidden="true" />
            </Link>
          </nav>
        </div>
      ) : null}
    </header>
  );
}

export default function Solutions() {
  const tr = useTranslator();
  const [selected, setSelected] = useState<Solution>(industries[0]);

  useEffect(() => {
    const sync = () => {
      const match = allSolutions.find((item) => window.location.hash === `#solution-${item.slug}`);
      if (match) setSelected(match);
    };
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  return (
    <section
      id="solutions"
      className="relative scroll-mt-20 bg-gallery-paper py-10 sm:py-14"
      aria-labelledby="solutions-title"
    >
      <div className="pointer-events-none absolute top-0" aria-hidden="true">
        {allSolutions.map((solution) => (
          <span id={`solution-${solution.slug}`} key={solution.slug} />
        ))}
      </div>

      <div className="landing-container">
        <p className="mb-2.5 text-sm font-medium text-tech-blue">{tr("Photography solutions")}</p>
        <h2
          id="solutions-title"
          className="max-w-2xl text-[clamp(1.875rem,4.4vw,3.15rem)] font-semibold leading-[1.06] tracking-[-0.035em] text-balance text-gallery-ink"
        >
          {tr("A gallery for every kind of shoot.")}
        </h2>

        <div className="mt-7 grid gap-4 lg:grid-cols-[300px_minmax(0,1fr)]">
          <div className="grid content-start gap-4 rounded-lg border border-gallery-line bg-gallery-surface p-3 sm:p-4 lg:gap-3 lg:p-3">
            {(
              [
                ["industry", tr("By industry"), industries],
                ["workflow", tr("By workflow"), tools],
              ] as const
            ).map(([groupKey, label, items]) => (
              <div key={groupKey}>
                <p className="px-2 pb-2 text-xs font-medium text-gallery-stone lg:pt-1">{label}</p>
                <div className="flex flex-wrap gap-1.5 lg:flex-col lg:gap-0.5">
                  {items.map((solution) => {
                    const Icon = solution.icon;
                    const isActive = selected.slug === solution.slug;
                    return (
                      <button
                        key={solution.slug}
                        type="button"
                        onClick={() => {
                          setSelected(solution);
                          if (typeof window !== "undefined") {
                            window.history.replaceState(null, "", `#solution-${solution.slug}`);
                          }
                        }}
                        aria-pressed={isActive}
                        className={`group inline-flex min-h-9 cursor-pointer items-center gap-2.5 rounded-sm border px-3 text-left text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-tech-blue lg:min-h-10 lg:w-full lg:text-sm ${
                          isActive
                            ? "border-transparent bg-tech-blue text-gallery-surface"
                            : "border-gallery-line text-gallery-stone hover:bg-gallery-paper-deep hover:text-gallery-ink lg:border-transparent"
                        }`}
                      >
                        <Icon className="hidden shrink-0 lg:block" size={16} strokeWidth={1.6} aria-hidden="true" />
                        <span className="lg:flex-1">{tr(solution.name)}</span>
                        <ChevronRight
                          className={`hidden shrink-0 transition-opacity lg:block ${
                            isActive ? "opacity-100" : "opacity-0"
                          }`}
                          size={15}
                          aria-hidden="true"
                        />
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <div aria-live="polite" aria-atomic="true">
            <figure
              key={selected.slug}
              className="relative m-0 flex h-full min-h-[440px] flex-col justify-end overflow-hidden rounded-lg bg-gallery-night ring-1 ring-black/[0.08] sm:min-h-[480px]"
            >
              <img
                src={selected.image}
                alt={tr(selected.name)}
                className="sf-gallery-fade absolute inset-0 h-full w-full object-cover"
                loading="lazy"
                decoding="async"
              />
              <div className="solution-shade pointer-events-none absolute inset-0" aria-hidden="true" />
              <figcaption className="relative p-5 text-gallery-surface sm:p-8 lg:p-10">
                <p className="mb-3 inline-flex rounded-sm border border-gallery-dark-line bg-gallery-night/45 px-3 py-1 text-[13px] font-medium backdrop-blur-md">
                  {tr(selected.name)}
                </p>
                <h3 className="max-w-xl text-2xl font-semibold leading-[1.12] tracking-[-0.025em] text-balance sm:text-[32px] lg:text-[38px]">
                  {tr(selected.summary)}
                </h3>
                <p className="mt-3 max-w-xl text-sm leading-6 text-white/80 text-pretty sm:text-base sm:leading-7">
                  {tr(selected.detail)}
                </p>
                <a
                  href="#workflow"
                  className="mt-4 inline-flex min-h-9 items-center gap-2 text-sm font-medium text-white transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-white"
                >
                  {tr("See how it works")}
                  <ArrowRight size={15} aria-hidden="true" />
                </a>
              </figcaption>
            </figure>
          </div>
        </div>
      </div>
    </section>
  );
}
