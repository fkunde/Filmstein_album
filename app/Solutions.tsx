"use client";

import { useTranslator } from "@/i18n/client";
import { useRef, useState, useEffect } from "react";
import Image from "next/image";
import {
  Aperture, Medal, GraduationCap, Backpack, Users, Heart, Megaphone,
  Mountain, PartyPopper, Camera, QrCode, CloudUpload, ShieldCheck,
  Globe2, Printer, ChevronDown, ArrowDown, type LucideIcon,
} from "lucide-react";
import styles from "./landing.module.css";

type Solution = {
  slug: string;
  name: string;
  icon: LucideIcon;
  summary: string;
  detail: string;
  image?: string;
};

const industries: Solution[] = [
  {slug:"events", name:"Conferences", icon:Aperture, summary:"Share highlights while the event is live.", detail:"Group keynotes, headshots and the reception into separate albums. Display one QR code at check-in and publish highlights as each session wraps."},
  {slug:"sports", name:"Sports", icon:Medal, summary:"Organize race days and tournaments.", detail:"Create a folder for each race or match. Have your team upload from different positions and publish the best shots for athletes and supporters."},
  {slug:"schools", name:"School portraits", icon:GraduationCap, summary:"Protect class and graduation photos.", detail:"Separate sessions by class, set a password for each album and send the relevant password to families. Watermark previews before sharing."},
  {slug:"trips", name:"Field trips", icon:Backpack, summary:"Collect photos from every stop.", detail:"Set up a folder for each stop and give group leaders an upload link. Review their submissions and publish selected photos in a password-protected gallery."},
  {slug:"teams", name:"Company culture", icon:Users, summary:"Bring team portraits and offsites together.", detail:"Collect headshots, group photos and candid moments in one project. Share the approved album with the internal team behind a password."},
  {slug:"weddings", name:"Weddings", icon:Heart, summary:"Show ceremony photos at the reception.", detail:"Publish a first look before dinner. Let guests contribute their own shots through an upload link and keep the couple’s private portraits in a separate protected album."},
  {slug:"brands", name:"Brand activations", icon:Megaphone, summary:"Turn booth portraits into take-home prints.", detail:"Set a campaign cover and display a QR code beside the photo booth. Queue selected portraits for printing while visitors browse the gallery."},
  {slug:"travel", name:"Travel", icon:Mountain, summary:"Deliver each tour as its own gallery.", detail:"Use a separate project for each tour group. Organize images by destination and send travelers a single gallery link at the end of their trip."},
  {slug:"parties", name:"Celebrations", icon:PartyPopper, summary:"Mix guest uploads with professional shots.", detail:"Share an upload link at the party. Keep guest contributions in their own folder and review them before adding them to the published collection."},
  {slug:"studios", name:"Studio sessions", icon:Camera, summary:"Give clients a private place to review.", detail:"Organize portraits by look, watermark the previews and share a password-protected album. Publish the final edits in a dedicated folder."},
];
const tools: Solution[] = [
  {slug:"galleries", name:"QR galleries", icon:QrCode, summary:"Open a gallery with a single scan.", detail:"Choose a cover and publish your selection. Show the gallery QR code at the venue so guests can browse on their phones without creating an account."},
  {slug:"uploads", name:"Guest uploads", icon:CloudUpload, summary:"Collect contributions by link.", detail:"Enable customer uploads for a folder, then share its upload link. Review submissions before making them visible to other guests."},
  {slug:"access", name:"Privacy controls", icon:ShieldCheck, summary:"Manage access and watermarks.", detail:"Decide which shots to publish. Keep working folders hidden, add passwords to private albums and apply a watermark to previews."},
  {slug:"prints", name:"On-site printing", icon:Printer, summary:"Manage a live print queue.", detail:"Send selected photos to a print queue at your event desk. Track the queue while the photography team continues uploading new work."},
];
const globalArticle = { slug:"global", name:"Global photography", summary:"International delivery and GDPR", icon:Globe2, image:"/solutions/filmstein-network-color.webp" };
const groups = [{name:"By industry", items:industries}, {name:"By workflow", items:[...tools, globalArticle]}];
const solutions = [...industries, ...tools];

export function SolutionMenu() {
  const tr = useTranslator();
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  return (
    <>
      <button ref={trigger} type="button" className={styles.trigger} popoverTarget="solution-menu"
        aria-controls="solution-menu" aria-expanded={open}>{tr("Solutions")} <ChevronDown size={16} aria-hidden="true"/>
      </button>
      <div id="solution-menu" ref={panel} popover="auto" className={styles.panel}
        onToggle={e => setOpen(e.currentTarget.matches(":popover-open"))}
        onBlur={e => {
          if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== trigger.current)
            panel.current?.hidePopover();
        }}>
        {groups.map(group => (
          <section key={group.name} className={styles.group}>
            <h2>{tr(group.name)}</h2>
            <div className={styles.tiles}>
              {group.items.map(({slug, name, summary, image, icon:Icon}) => (
                <a key={slug} href={slug === "global" ? "/solutions/global" : "#solution-"+slug} onClick={() => panel.current?.hidePopover()}>
                  <span className={styles.thumb}>
                    {image ? <Image src={image} alt="" fill sizes="(max-width: 700px) 44vw, 18vw"/> : <Icon aria-hidden="true" strokeWidth={1.4}/>}
                  </span>
                  <strong>{tr(name)}</strong>
                  <span>{tr(summary)}</span>
                </a>
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}

export default function Solutions() {
  const tr = useTranslator();
  const [scene, setScene] = useState(industries[0]);
  useEffect(() => {
    const sync = () => {
      const match = solutions.find(s => location.hash === "#solution-"+s.slug);
      if (match) setScene(match);
    };
    sync();
    window.addEventListener("hashchange",sync);
    return () => window.removeEventListener("hashchange",sync);
  }, []);
  return (
    <section id="solutions" className={styles.wrap} aria-label={tr("Photography solutions")}>
      {solutions.map(s => <div key={s.slug} className={styles.anchor} id={"solution-"+s.slug} tabIndex={-1}/>)}
      <div className={styles.scenario}>
        <Image src={scene.image || "/landing/snapflare-hero-studio.png"} width={900} height={560} sizes="(max-width: 760px) 92vw, 46vw" alt="" />
        <div aria-live="polite">
          <strong>{tr(scene.name)}</strong>
          <div key={scene.slug}>
            <h2>{tr(scene.summary)}</h2><p>{tr(scene.detail)}</p>
            <a href="#workflow">{tr("See how it works")} <ArrowDown size={17} aria-hidden="true"/></a>
          </div>
        </div>
      </div>
    </section>
  );
}
