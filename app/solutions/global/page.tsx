import Link from "next/link";
import { ArrowLeft, ArrowUpRight, Plus } from "lucide-react";
import { LanguagePicker } from "@/i18n/client";
import { getLanguage } from "@/i18n/server";
import SnapflareLogo from "@/components/SnapflareLogo";

const contact = "mailto:info@filmstein.com?subject=Filmstein%20Global";

export async function generateMetadata() {
  const { locale } = await getLanguage();
  return {
    title:
      {
        zh: "全球化影像服务与数据合规",
        en: "International photography and data protection",
        de: "Internationale Fotografie und Datenschutz",
      }[locale] + " | Filmstein",
  };
}

export default async function GlobalSolution() {
  const { locale } = await getLanguage();
  const t = (zh: string, en: string, de: string) => ({ zh, en, de })[locale];

  const privacy = [
    [
      t("合法、透明的数据处理", "Lawfulness and transparency", "Rechtsgrundlage und Transparenz"),
      t(
        "活动前，我们与主办方分别确认现场记录、企业内部使用和商业宣传的目的、处理依据与责任分工。告知内容应说明拍摄安排、照片用途及联系渠道。需要同意时，按具体用途取得授权。",
        "Before the event we agree on roles and a legal basis for each use, from internal documentation to advertising. Notices explain the shoot, intended uses and whom to contact. Where consent is needed, it is sought for each purpose.",
        "Vorab klären wir mit dem Veranstalter Zuständigkeiten und Rechtsgrundlagen für Dokumentation, interne Nutzung und Werbung. Hinweise erklären Aufnahmezweck und Kontaktwege. Wenn nötig, holen wir zweckbezogene Einwilligungen ein.",
      ),
    ],
    [
      t("数据最小化", "Data minimisation", "Datenminimierung"),
      t(
        "浏览者可通过链接或二维码打开已发布的相册，无需为看照片注册账号。Snapflare 不提供 AI 人脸识别找图，也不会为此创建人脸识别档案。",
        "Guests open published galleries by link or QR code without creating an account. Snapflare does not offer facial recognition search or create face profiles for that purpose.",
        "Gäste öffnen freigegebene Galerien per Link oder QR-Code ohne Registrierung. Snapflare bietet keine Bildsuche per Gesichtserkennung an und erstellt dafür keine Gesichtsprofile.",
      ),
    ],
    [
      t("访问控制与隐私保护", "Access controls", "Zugriffsschutz"),
      t(
        "摄影团队选择要发布的照片，隐藏工作文件夹，并为指定相册设置密码。主办方可按受众安排下载权限和预览水印。二维码便于访问，私密内容应另设访问限制。",
        "Choose what to publish, hide working folders and protect selected albums with passwords. Set download permissions and preview watermarks for the audience. A QR code alone does not restrict access.",
        "Das Team wählt Bilder aus, verbirgt Arbeitsordner und schützt Alben mit Passwörtern. Downloadrechte und Wasserzeichen richten sich nach der Zielgruppe. Ein QR-Code allein ist kein Zugriffsschutz.",
      ),
    ],
    [
      t("个人权利与请求处理", "Individual rights", "Betroffenenrechte"),
      t(
        "如需查阅、更正、删除照片，或申请限制处理、反对处理及数据可携带，请联系活动主办方或下方邮箱，并提供活动名称和照片编号。我们按项目职责协助处理适用请求。基于同意的处理，可随时撤回同意。",
        "For access, correction, erasure, restriction, objection or data portability, contact the organiser or email us with the event name and photo reference. We assist according to our role and the applicable conditions. Consent may be withdrawn at any time.",
        "Für Auskunft, Berichtigung, Löschung, Einschränkung, Widerspruch oder Datenübertragbarkeit wenden Sie sich mit Veranstaltung und Bildnummer an den Veranstalter oder an uns. Wir unterstützen im Rahmen unserer Rolle und der gesetzlichen Voraussetzungen. Einwilligungen können jederzeit widerrufen werden.",
      ),
    ],
    [
      t("影像的保存与删除", "Retention and deletion", "Aufbewahrung und Löschung"),
      t(
        "拍摄前约定采集范围、保存期限与接收方。拍摄中按项目管理上传和筛选。交付时核对访问与下载权限。项目结束后，根据合同约定和适用法律要求归档、移交或删除文件。",
        "Agree on scope, recipients and retention before shooting. Review uploads during the event and check permissions at handover. Archive, transfer or delete files according to the contract and applicable law.",
        "Vor dem Termin werden Umfang, Empfänger und Fristen vereinbart. Während der Veranstaltung prüfen wir Uploads und vor der Übergabe die Zugriffsrechte. Danach werden Dateien nach Vertrag und geltendem Recht archiviert, übergeben oder gelöscht.",
      ),
    ],
    [
      t("跨境数据传输", "International transfers", "Internationale Datenübermittlung"),
      t(
        "项目评估包括第三方服务提供商、CDN 分发节点和境外访问。涉及向欧洲经济区以外传输个人数据时，按具体情况核对充分性决定、标准合同条款（SCC）及必要的补充保障措施。",
        "We review service providers, CDN locations and remote access. For transfers outside the European Economic Area, we assess applicable mechanisms such as adequacy decisions, standard contractual clauses and any necessary supplementary safeguards.",
        "Wir prüfen Dienstleister, CDN-Standorte und Fernzugriffe. Bei Übermittlungen außerhalb des EWR prüfen wir unter anderem Angemessenheitsbeschlüsse, Standardvertragsklauseln und erforderliche ergänzende Schutzmaßnahmen.",
      ),
    ],
  ];

  const renderFigure = (src: string, alt: string, caption: string) => (
    <figure className="my-10 sm:my-14">
      <div className="overflow-hidden rounded-xl border border-gallery-line bg-gallery-paper-deep shadow-xs ring-1 ring-black/[0.06]">
        <img
          src={src}
          alt={alt}
          width={2496}
          height={1664}
          loading="lazy"
          decoding="async"
          className="aspect-[16/10] w-full object-cover"
        />
      </div>
      <figcaption className="mt-3 text-xs text-gallery-stone">{caption}</figcaption>
    </figure>
  );

  return (
    <div className="min-h-screen bg-gallery-paper text-gallery-ink">
      <header className="sticky top-0 z-40 border-b border-gallery-line bg-gallery-paper/95 backdrop-blur-xl">
        <div className="landing-container flex h-16 items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <Link
              href="/"
              aria-label="Filmstein · Snapflare"
              className="inline-flex items-center focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-tech-blue"
            >
              <SnapflareLogo compact />
            </Link>
            <Link
              href="/"
              className="hidden items-center gap-1.5 text-sm font-medium text-gallery-stone transition-colors hover:text-gallery-ink sm:inline-flex"
            >
              <ArrowLeft size={15} aria-hidden="true" />
              {t("返回首页", "Back to home", "Zur Startseite")}
            </Link>
          </div>
          <nav className="flex items-center gap-4 text-sm font-medium">
            <a
              href="#privacy"
              className="hidden text-gallery-stone transition-colors hover:text-gallery-ink sm:inline-block"
            >
              {t("数据保护", "Privacy", "Datenschutz")}
            </a>
            <LanguagePicker />
          </nav>
        </div>
      </header>

      <main className="landing-container py-12 sm:py-16 lg:py-20">
        <article className="mx-auto max-w-4xl">
          {/* Hero lead */}
          <div className="mx-auto max-w-3xl text-center">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-tech-blue">
              {t(
                "全球拍摄 · 德国存储 · 全球交付",
                "Global photography · German hosting · Worldwide delivery",
                "Weltweit fotografiert · In Deutschland gespeichert",
              )}
            </p>
            <h1 className="mt-4 text-[clamp(2.2rem,5vw,3.75rem)] font-semibold leading-[1.06] tracking-[-0.035em] text-balance text-gallery-ink">
              {t(
                "全球化影像服务与数据合规",
                "International photography and data protection",
                "Internationale Fotografie und Datenschutz",
              )}
            </h1>
            <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-pretty text-gallery-stone sm:text-lg">
              {t(
                "Filmstein 携手各地摄影师，通过自主研发的 Snapflare 平台，让相册浏览者和远程团队在活动进行时就能看到精彩瞬间。",
                "Filmstein connects local photographers with guests and remote teams through Snapflare, our gallery platform for sharing photos while the event is still underway.",
                "Filmstein verbindet lokale Fotografen, Gäste und internationale Teams. Über unsere Plattform Snapflare teilen Sie Bilder noch während der Veranstaltung.",
              )}
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <a className="landing-button" href={contact}>
                {t("获取专属方案", "Discuss your event", "Projekt anfragen")}
                <ArrowUpRight size={17} strokeWidth={1.75} aria-hidden="true" />
              </a>
              <a className="landing-button-ghost" href="#privacy">
                {t("查看 GDPR 合规说明", "Read GDPR overview", "DSGVO-Überblick lesen")}
              </a>
            </div>
          </div>

          {renderFigure(
            "/landing/gallery/galleries.webp",
            t(
              "Snapflare 现场二维码与多端相册交付",
              "Snapflare QR gallery delivery on mobile and print",
              "Snapflare QR-Galerie auf Smartphone und Druck",
            ),
            t(
              "现场扫码即看已发布相册，无需安装应用或注册账号。",
              "Guests open published galleries by link or QR code—no app install or account needed.",
              "Gäste öffnen freigegebene Galerien per Link oder QR-Code – ohne App oder Konto.",
            ),
          )}

          <section className="mx-auto max-w-2xl py-6 sm:py-8">
            <h2 className="text-[clamp(1.6rem,3vw,2.25rem)] font-semibold leading-tight tracking-[-0.03em] text-balance text-gallery-ink">
              {t("全球资源，本地执行", "Local teams across borders", "Lokale Teams für internationale Projekte")}
            </h2>
            <p className="mt-4 text-base leading-8 text-pretty text-gallery-stone">
              {t(
                "我们在多个国家拥有合作摄影师。巡回发布会、行业展会或跨国会议开始前，我们与各地团队统一拍摄清单、品牌风格和交付时间。现场摄影师按场次上传，异地市场团队可直接查看已发布的素材。",
                "Our network spans multiple countries. Before a roadshow, trade fair or conference, we agree on a shot list, brand style and deadlines with each local team. Photographers upload by session so remote marketing teams can access published shots.",
                "Unser Netzwerk umfasst mehrere Länder. Vor Roadshows, Messen und Konferenzen stimmen wir Motivlisten, Bildsprache und Termine mit lokalen Teams ab. Die Bilder werden nach Programmpunkt hochgeladen und nach Freigabe für Marketingteams verfügbar.",
              )}
            </p>
          </section>

          {renderFigure(
            "/landing/gallery/teams.webp",
            t(
              "多地拍摄、团队协作与现场发布",
              "International photography and editorial team coordination",
              "Internationale Fotografie und Teamkoordination",
            ),
            t(
              "跨地区摄影与编辑团队按统一视觉规范协同交付。",
              "Coordinated local photographers and editors delivering under one visual brief.",
              "Koordinierte lokale Fotografen und Redaktionsteams unter einem einheitlichen Briefing.",
            ),
          )}

          <section className="mx-auto max-w-2xl py-6 sm:py-8">
            <h2 className="text-[clamp(1.6rem,3vw,2.25rem)] font-semibold leading-tight tracking-[-0.03em] text-balance text-gallery-ink">
              {t("从拍摄现场到全球相册", "From the venue to a global gallery", "Vom Aufnahmeort zur Onlinegalerie")}
            </h2>
            <p className="mt-4 text-base leading-8 text-pretty text-gallery-stone">
              {t(
                "多位摄影师可以按场地、时间或主题整理照片。选片后，团队可设置品牌封面、水印和分享信息，再通过二维码或链接发布多语言相册。现场打印台还能把选中的照片印出来，让浏览者带走。",
                "Organise work from multiple photographers by venue, time or subject. Add a branded cover, watermarks and sharing text, then publish a multilingual gallery by link or QR code. Send selected shots to the on-site print desk for guests to take home.",
                "Ordnen Sie Fotos nach Ort, Zeit oder Thema. Ergänzen Sie Titelbild, Wasserzeichen und Freigabetext. Die mehrsprachige Galerie erreichen Gäste über einen Link oder QR-Code. Ausgewählte Aufnahmen lassen sich vor Ort drucken.",
              )}
            </p>
          </section>

          {renderFigure(
            "/landing/gallery/access.webp",
            t(
              "德国数据中心存储与分级访问控制",
              "Protected archival storage and access controls",
              "Geschützte Archivierung und Zugriffskontrolle",
            ),
            t(
              "德国数据中心托管原片，配合分相册密码、水印与下载权限管理。",
              "Primary hosting in German data centres with album passwords, watermarks, and download permissions.",
              "Primäre Speicherung in deutschen Rechenzentren mit Albumpasswörtern, Wasserzeichen und Downloadrechten.",
            ),
          )}

          <section className="mx-auto max-w-2xl py-6 sm:py-8">
            <h2 className="text-[clamp(1.6rem,3vw,2.25rem)] font-semibold leading-tight tracking-[-0.03em] text-balance text-gallery-ink">
              {t("德国数据中心与全球访问", "German data centres and global access", "Deutsche Rechenzentren und weltweiter Zugriff")}
            </h2>
            <p className="mt-4 text-base leading-8 text-pretty text-gallery-stone">
              {t(
                "核心影像文件存储在德国数据中心。全球 CDN 通过就近分发改善相册加载速度。存储位置、缓存位置和访问地点可能不同，我们在项目开始前与客户分别确认内容分发范围、缓存策略和访问权限。",
                "Primary image files are stored in German data centres. A global CDN helps galleries load closer to viewers. Storage, caching and access locations may differ. We review distribution regions, cache policies and access rights with each client.",
                "Die primären Bilddateien liegen in deutschen Rechenzentren. Ein globales CDN verkürzt Ladewege. Speicherort, Cache und Zugriffsort können voneinander abweichen. Wir klären Verteilungsregionen, Cache-Regeln und Zugriffsrechte vor Projektbeginn.",
              )}
            </p>
          </section>

          {/* GDPR Privacy accordion */}
          <section
            id="privacy"
            className="mx-auto my-8 max-w-2xl scroll-mt-24 rounded-xl border border-gallery-line bg-gallery-surface p-6 shadow-xs sm:p-8"
          >
            <h2 className="text-[clamp(1.5rem,2.8vw,2rem)] font-semibold leading-tight tracking-[-0.03em] text-balance text-gallery-ink">
              {t("GDPR 数据保护与隐私合规", "Privacy under the GDPR", "Datenschutz nach der DSGVO")}
            </h2>
            <p className="mt-3 text-sm leading-7 text-pretty text-gallery-stone sm:text-base">
              {t(
                "Filmstein 的隐私管理体系以欧盟《通用数据保护条例》为基础，覆盖拍摄准备、照片发布和项目结束后的文件处理。以下安排按项目角色及适用要求落实。",
                "Our privacy framework is based on the EU General Data Protection Regulation. We apply it from planning through publication and archiving, according to our role in each project.",
                "Unser Datenschutzkonzept orientiert sich an der EU-Datenschutz-Grundverordnung. Es begleitet Planung, Veröffentlichung und Archivierung entsprechend unserer jeweiligen Rolle.",
              )}
            </p>

            <div className="mt-6 border-t border-gallery-line">
              {privacy.map(([title, copy], i) => (
                <details
                  key={title}
                  open={i === 0}
                  className="group border-b border-gallery-line"
                >
                  <summary className="flex min-h-14 cursor-pointer list-none items-center gap-4 py-3 text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-tech-blue [&::-webkit-details-marker]:hidden">
                    <span className="text-xs font-semibold tabular-nums text-gallery-stone">
                      0{i + 1}
                    </span>
                    <span className="flex-1 text-base font-medium text-gallery-ink">
                      {title}
                    </span>
                    <Plus
                      size={18}
                      strokeWidth={1.6}
                      aria-hidden="true"
                      className="shrink-0 text-gallery-stone transition-transform duration-200 group-open:rotate-45"
                    />
                  </summary>
                  <p className="pb-5 pl-8 text-sm leading-7 text-pretty text-gallery-stone">
                    {copy}
                  </p>
                </details>
              ))}
            </div>

            <a
              className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-tech-blue underline underline-offset-4 hover:opacity-80"
              href={"https://eur-lex.europa.eu/eli/reg/2016/679/oj/" + (locale === "de" ? "deu" : "eng")}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("查阅 GDPR 法规原文（英文）", "Read the GDPR", "DSGVO im Wortlaut")}
              <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          </section>

          {renderFigure(
            "/landing/gallery/conferences.webp",
            t(
              "全球峰会、国际展会、品牌营销与企业会议",
              "International conferences and live event photography",
              "Internationale Konferenzen und Eventfotografie",
            ),
            t(
              "覆盖国际峰会、品牌发布会、体育赛事与跨国企业活动。",
              "Covering international summits, product launches, sports tournaments, and corporate events.",
              "Für internationale Konferenzen, Produktstarts, Sportveranstaltungen und Firmenevents.",
            ),
          )}

          <section className="mx-auto max-w-2xl py-6 sm:py-8">
            <h2 className="text-[clamp(1.6rem,3vw,2.25rem)] font-semibold leading-tight tracking-[-0.03em] text-balance text-gallery-ink">
              {t("全球应用场景", "Events we cover", "Einsatzbereiche")}
            </h2>
            <p className="mt-4 text-base leading-8 text-pretty text-gallery-stone">
              {t(
                "国际展会与品牌发布会需要快速交付现场照片，企业会议需要区分内部记录与公开宣传。体育赛事可按赛区和场次组织相册。国际婚礼、毕业典礼和文化交流项目则可以通过多语言页面与相册密码，邀请指定亲友浏览照片。",
                "Exhibitions and launches need fast publishing. Conferences need separate internal and press collections. Organise sports by match or venue. For weddings, graduations and cultural exchanges, invite families through multilingual, password-protected albums.",
                "Messen und Produktstarts erfordern schnelle Veröffentlichungen. Bei Tagungen lassen sich Pressebilder und interne Aufnahmen trennen. Sportfotos werden nach Begegnung sortiert. Für Hochzeiten, Abschlussfeiern und Kulturaustausch eignen sich mehrsprachige, passwortgeschützte Alben.",
              )}
            </p>
          </section>

          <section className="mx-auto max-w-2xl border-t border-gallery-line py-8 sm:py-10">
            <h2 className="text-[clamp(1.6rem,3vw,2.25rem)] font-semibold leading-tight tracking-[-0.03em] text-balance text-gallery-ink">
              {t("为什么选择 Filmstein？", "Why Filmstein?", "Warum Filmstein?")}
            </h2>
            <p className="mt-4 text-base leading-8 text-pretty text-gallery-stone">
              {t(
                "一个项目团队协调多地拍摄，一套品牌规范贯穿交付。德国存储与权限管理方便企业规划数据使用，多语言相册和现场打印让浏览者自行选择喜欢的取片方式。",
                "One team coordinates local shoots under one visual brief. German hosting and access controls help you plan data use. Guests can choose a digital gallery or a physical print.",
                "Ein Team koordiniert alle Standorte mit einem gemeinsamen Bildkonzept. Hosting in Deutschland und Zugriffsrechte erleichtern die Planung. Gäste wählen zwischen Onlinegalerie und Ausdruck.",
              )}
            </p>
          </section>

          {/* Closing CTA */}
          <section className="night-panel mt-8 rounded-xl px-6 py-10 text-center text-gallery-surface sm:px-12 sm:py-14">
            <h2 className="text-[clamp(1.75rem,3.6vw,2.6rem)] font-semibold leading-tight tracking-[-0.03em] text-balance">
              {t("下一场活动，在哪里见？", "Where is your next event?", "Wo findet Ihr nächstes Event statt?")}
            </h2>
            <p className="mx-auto mt-3 max-w-xl text-sm leading-7 text-white/75 sm:text-base">
              {t(
                "告诉我们活动城市、日期和交付要求，我们将为您制定拍摄方案。",
                "Send the city, dates and delivery requirements for a tailored plan.",
                "Nennen Sie uns Ort, Termin und gewünschte Bildlieferung für ein individuelles Angebot.",
              )}
            </p>
            <div className="mt-7 flex justify-center">
              <a
                className="inline-flex min-h-12 items-center gap-2 rounded-sm bg-gallery-surface px-6 text-sm font-semibold text-gallery-ink transition-colors hover:bg-gallery-paper-deep"
                href={contact}
              >
                info@filmstein.com
                <ArrowUpRight size={16} aria-hidden="true" />
              </a>
            </div>
          </section>
        </article>
      </main>
    </div>
  );
}
