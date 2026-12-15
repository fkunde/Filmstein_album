import { LanguagePicker } from "@/i18n/client";
import { getTranslator, getLanguage } from "@/i18n/server";
import Link from "next/link";
import Image from "next/image";
import { ArrowDown, ArrowRight, CloudUpload, Plus, Printer, QrCode } from "lucide-react";
import SnapflareLogo from "@/components/SnapflareLogo";
import { getAuthenticatedAdminUser } from "@/lib/auth/session";
import Solutions, { SolutionMenu } from "./Solutions";
import styles from "./landing.module.css";

const steps = [
  [CloudUpload, "Bring the shoot together", "Create a project for the event. Upload photos from your team and sort them into folders by session or location."],
  [QrCode, "Publish your picks", "Choose a cover, publish selected photos and display the gallery QR code at the venue. Guests can scan it with their phones."],
  [Printer, "Hand over the photos", "Offer downloads from the gallery or send selected shots to the on-site print queue for guests to take home."],
] as const;

const questions = [
  ["Do guests need an account?", "No. Guests can open a published gallery in their browser using a link or QR code. If you set a password, share it with them separately."],
  ["Can I keep some photos private?", "Yes. Publish only the images you want guests to see. You can also hide folders, protect an album with a password and watermark previews."],
  ["Can guests add their own photos?", "Yes. Enable customer uploads for a folder and share its upload link. You can review submissions before publishing them."],
  ["How do I get an invite?", "Email info@filmstein.com with the kind of events you shoot. Once you receive a code, choose “Register with invite” to set up your account."],
];

export default async function Home() {
  const tr = await getTranslator();
  const {locale} = await getLanguage();
  const adminUser = await getAuthenticatedAdminUser();
  const action = adminUser ? "/dashboard" : "mailto:info@filmstein.com?subject=Snapflare%20invite";
  const label = tr(adminUser ? "Open dashboard" : "Request an invite");
  return (
    <main className={styles.home}>
      <a className={styles.skip} href="#intro">{tr("Skip to content")}</a>
      <header className={styles.header}>
        <div className={styles.wrap}>
          <Link href="/" aria-label={tr("Snapflare home")}><SnapflareLogo compact /></Link>
          <nav aria-label={tr("Main")}>
            <SolutionMenu />
            <a href="#workflow">{tr("How it works")}</a>
            <a href="#faq">{tr("FAQ")}</a>
          </nav>
          <div className={styles.actions}>
            <LanguagePicker />
            {!adminUser && <Link href="/login">{tr("Log in")}</Link>}
            <Link className={styles.cta} href={action}>{adminUser ? tr("Dashboard") : label}<ArrowRight size={17}/></Link>
          </div>
        </div>
      </header>
      <section id="intro" className={styles.hero}>
        <Image src="/landing/event-delivery.webp" alt={tr("An event photographer and a guest looking at photos together on her phone")} fill preload sizes="100vw" unoptimized />
        <div className={styles.wrap}>
          <h1>{locale === "zh" ? <>现场拍摄<br/>即时交付</> : locale === "de" ? <>Fotos teilen,<br/>noch vor dem<br/><em>Abschied.</em></> : <>Deliver photos<br/>before guests<br/><em>head home.</em></>}</h1>
          <p>{tr("Publish a gallery, share it by QR code and print on site while the event is still in full swing.")}</p>
          <div className={styles.actions}>
            <Link href={action} className={styles.cta}>{label}<ArrowRight size={19}/></Link>
            <a href="#solutions">{tr("Explore solutions")} <ArrowDown size={17}/></a>
          </div>
        </div>
      </section>
      <Solutions />
      <section id="workflow" className={styles.workflow}>
        <div className={styles.wrap}>
          <h2>{tr("From camera to guest")}</h2>
          <ol>{steps.map(([Icon, title, copy]) => (
            <li key={title}><Icon size={34} strokeWidth={1.6}/><h3>{tr(title)}</h3><p>{tr(copy)}</p></li>
          ))}</ol>
        </div>
      </section>
      <section id="faq" className={styles.wrap}>
        <div className={styles.faq}>
          <h2>{tr("Common questions")}</h2>
          <div>{questions.map(([q,a]) => (
            <details key={q}><summary>{tr(q)}<Plus size={19}/></summary><p>{tr(a)}</p></details>
          ))}</div>
        </div>
      </section>
      <section className={styles.end}>
        <h2>{tr("Planning your next shoot?")}</h2>
        <div className={styles.actions}>
          <Link href={action} className={styles.cta}>{label}<ArrowRight size={18}/></Link>
          {!adminUser && <Link href="/login?mode=register">{tr("Register with invite")} <ArrowRight size={16}/></Link>}
        </div>
      </section>
    </main>
  );
}
