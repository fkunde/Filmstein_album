import Link from "next/link";
import Image from "next/image";
import { ArrowUpRight, Plus } from "lucide-react";
import { LanguagePicker } from "@/i18n/client";
import { getLanguage } from "@/i18n/server";
import s from "./article.module.css";

const contact = "mailto:info@filmstein.com?subject=Filmstein%20Global";
export async function generateMetadata(){
  const {locale} = await getLanguage();
  return {title: {zh:"全球化影像服务与数据合规", en:"International photography and data protection",de:"Internationale Fotografie und Datenschutz"}[locale]+" | Filmstein"};
}

export default async function GlobalSolution(){
  const {locale} = await getLanguage();
  const t = (zh:string,en:string,de:string) => ({zh,en,de})[locale];
  const privacy = [
    [t("合法、透明的数据处理","Lawfulness and transparency","Rechtsgrundlage und Transparenz"),
     t("活动前，我们与主办方分别确认现场记录、企业内部使用和商业宣传的目的、处理依据与责任分工。告知内容应说明拍摄安排、照片用途及联系渠道。需要同意时，按具体用途取得授权。","Before the event we agree on roles and a legal basis for each use, from internal documentation to advertising. Notices explain the shoot, intended uses and whom to contact. Where consent is needed, it is sought for each purpose.","Vorab klären wir mit dem Veranstalter Zuständigkeiten und Rechtsgrundlagen für Dokumentation, interne Nutzung und Werbung. Hinweise erklären Aufnahmezweck und Kontaktwege. Wenn nötig, holen wir zweckbezogene Einwilligungen ein.")],
    [t("数据最小化","Data minimisation","Datenminimierung"),
     t("浏览者可通过链接或二维码打开已发布的相册，无需为看照片注册账号。Snapflare 不提供 AI 人脸识别找图，也不会为此创建人脸识别档案。","Guests open published galleries by link or QR code without creating an account. Snapflare does not offer facial recognition search or create face profiles for that purpose.","Gäste öffnen freigegebene Galerien per Link oder QR-Code ohne Registrierung. Snapflare bietet keine Bildsuche per Gesichtserkennung an und erstellt dafür keine Gesichtsprofile.")],
    [t("访问控制与隐私保护","Access controls","Zugriffsschutz"),
     t("摄影团队选择要发布的照片，隐藏工作文件夹，并为指定相册设置密码。主办方可按受众安排下载权限和预览水印。二维码便于访问，私密内容应另设访问限制。","Choose what to publish, hide working folders and protect selected albums with passwords. Set download permissions and preview watermarks for the audience. A QR code alone does not restrict access.","Das Team wählt Bilder aus, verbirgt Arbeitsordner und schützt Alben mit Passwörtern. Downloadrechte und Wasserzeichen richten sich nach der Zielgruppe. Ein QR-Code allein ist kein Zugriffsschutz.")],
    [t("个人权利与请求处理","Individual rights","Betroffenenrechte"),
     t("如需查阅、更正、删除照片，或申请限制处理、反对处理及数据可携带，请联系活动主办方或下方邮箱，并提供活动名称和照片编号。我们按项目职责协助处理适用请求。基于同意的处理，可随时撤回同意。","For access, correction, erasure, restriction, objection or data portability, contact the organiser or email us with the event name and photo reference. We assist according to our role and the applicable conditions. Consent may be withdrawn at any time.","Für Auskunft, Berichtigung, Löschung, Einschränkung, Widerspruch oder Datenübertragbarkeit wenden Sie sich mit Veranstaltung und Bildnummer an den Veranstalter oder an uns. Wir unterstützen im Rahmen unserer Rolle und der gesetzlichen Voraussetzungen. Einwilligungen können jederzeit widerrufen werden.")],
    [t("影像的保存与删除","Retention and deletion","Aufbewahrung und Löschung"),
     t("拍摄前约定采集范围、保存期限与接收方。拍摄中按项目管理上传和筛选。交付时核对访问与下载权限。项目结束后，根据合同约定和适用法律要求归档、移交或删除文件。","Agree on scope, recipients and retention before shooting. Review uploads during the event and check permissions at handover. Archive, transfer or delete files according to the contract and applicable law.","Vor dem Termin werden Umfang, Empfänger und Fristen vereinbart. Während der Veranstaltung prüfen wir Uploads und vor der Übergabe die Zugriffsrechte. Danach werden Dateien nach Vertrag und geltendem Recht archiviert, übergeben oder gelöscht.")],
    [t("跨境数据传输","International transfers","Internationale Datenübermittlung"),
     t("项目评估包括第三方服务提供商、CDN 分发节点和境外访问。涉及向欧洲经济区以外传输个人数据时，按具体情况核对充分性决定、标准合同条款（SCC）及必要的补充保障措施。","We review service providers, CDN locations and remote access. For transfers outside the European Economic Area, we assess applicable mechanisms such as adequacy decisions, standard contractual clauses and any necessary supplementary safeguards.","Wir prüfen Dienstleister, CDN-Standorte und Fernzugriffe. Bei Übermittlungen außerhalb des EWR prüfen wir unter anderem Angemessenheitsbeschlüsse, Standardvertragsklauseln und erforderliche ergänzende Schutzmaßnahmen.")],
  ];
  const figure = (name:string, alt:string, photo:number) => (
    <figure>
      <a href={`/solutions/filmstein-${name}-color.webp`} target="_blank" rel="noopener noreferrer">
        <Image src={locale==="zh" ? `/solutions/filmstein-${name}-color.webp` : `/solutions/global-${photo}.webp`} width={1672} height={941} alt={alt} unoptimized/>
        <span><ArrowUpRight size={17} aria-hidden="true"/>{t("查看大图","Chinese infographic","Infografik auf Chinesisch")}</span>
      </a>
    </figure>
  );
  return <main className={s.article}>
    <header><div>
      <Link href="/" aria-label="Filmstein · Snapflare"><span className={s.logo}><Image src="/solutions/filmstein.png" alt="Filmstein.com" width={1852} height={720} unoptimized/></span></Link>
      <nav><Link href="/">{t("首页","Home","Startseite")}</Link><a href="#privacy">{t("数据保护","Privacy","Datenschutz")}</a><LanguagePicker/></nav>
    </div></header>
    <article>
      <div className={s.lead}>
        <p>{t("全球拍摄　·　德国存储　·　全球交付","Global photography · German hosting · Worldwide delivery","Weltweit fotografiert · In Deutschland gespeichert")}</p>
        <h1>{t("全球化影像服务与数据合规","International photography and data protection","Internationale Fotografie und Datenschutz")}</h1>
        <p>{t("Filmstein 携手各地摄影师，通过自主研发的 Snapflare 平台，让相册浏览者和远程团队在活动进行时就能看到精彩瞬间。","Filmstein connects local photographers with guests and remote teams through Snapflare, our gallery platform for sharing photos while the event is still underway.","Filmstein verbindet lokale Fotografen, Gäste und internationale Teams. Über unsere Plattform Snapflare teilen Sie Bilder noch während der Veranstaltung.")}</p>
        <a className={s.cta} href={contact}>{t("获取专属方案","Discuss your event","Projekt anfragen")} ↗</a>
      </div>
      {figure("platform",t("Snapflare 电脑和手机相册展示","Snapflare galleries on desktop and mobile","Snapflare auf Desktop und Smartphone"),2)}
      <section>
        <h2>{t("全球资源，本地执行","Local teams across borders","Lokale Teams für internationale Projekte")}</h2>
        <p>{t("我们在多个国家拥有合作摄影师。巡回发布会、行业展会或跨国会议开始前，我们与各地团队统一拍摄清单、品牌风格和交付时间。现场摄影师按场次上传，异地市场团队可直接查看已发布的素材。","Our network spans multiple countries. Before a roadshow, trade fair or conference, we agree on a shot list, brand style and deadlines with each local team. Photographers upload by session so remote marketing teams can access published shots.","Unser Netzwerk umfasst mehrere Länder. Vor Roadshows, Messen und Konferenzen stimmen wir Motivlisten, Bildsprache und Termine mit lokalen Teams ab. Die Bilder werden nach Programmpunkt hochgeladen und nach Freigabe für Marketingteams verfügbar.")}</p>
      </section>
      {figure("delivery",t("多地拍摄、团队协作与现场发布","Photography and team coordination","Fotografie und Teamarbeit"),1)}
      <section>
        <h2>{t("从拍摄现场到全球相册","From the venue to a global gallery","Vom Aufnahmeort zur Onlinegalerie")}</h2>
        <p>{t("多位摄影师可以按场地、时间或主题整理照片。选片后，团队可设置品牌封面、水印和分享信息，再通过二维码或链接发布多语言相册。现场打印台还能把选中的照片印出来，让浏览者带走。","Organise work from multiple photographers by venue, time or subject. Add a branded cover, watermarks and sharing text, then publish a multilingual gallery by link or QR code. Send selected shots to the on-site print desk for guests to take home.","Ordnen Sie Fotos nach Ort, Zeit oder Thema. Ergänzen Sie Titelbild, Wasserzeichen und Freigabetext. Die mehrsprachige Galerie erreichen Gäste über einen Link oder QR-Code. Ausgewählte Aufnahmen lassen sich vor Ort drucken.")}</p>
      </section>
      {figure("network",t("全球摄影师网络、德国数据中心、多语言相册和 CDN 加速","Worldwide gallery delivery and German storage","Globale Bereitstellung und Speicherung in Deutschland"),0)}
      <section>
        <h2>{t("德国数据中心与全球访问","German data centres and global access","Deutsche Rechenzentren und weltweiter Zugriff")}</h2>
        <p>{t("核心影像文件存储在德国数据中心。全球 CDN 通过就近分发改善相册加载速度。存储位置、缓存位置和访问地点可能不同，我们在项目开始前与客户分别确认内容分发范围、缓存策略和访问权限。","Primary image files are stored in German data centres. A global CDN helps galleries load closer to viewers. Storage, caching and access locations may differ. We review distribution regions, cache policies and access rights with each client.","Die primären Bilddateien liegen in deutschen Rechenzentren. Ein globales CDN verkürzt Ladewege. Speicherort, Cache und Zugriffsort können voneinander abweichen. Wir klären Verteilungsregionen, Cache-Regeln und Zugriffsrechte vor Projektbeginn.")}</p>
      </section>
      <section id="privacy">
        <h2>{t("GDPR 数据保护与隐私合规","Privacy under the GDPR","Datenschutz nach der DSGVO")}</h2>
        <p>{t("Filmstein 的隐私管理体系以欧盟《通用数据保护条例》为基础，覆盖拍摄准备、照片发布和项目结束后的文件处理。以下安排按项目角色及适用要求落实。","Our privacy framework is based on the EU General Data Protection Regulation. We apply it from planning through publication and archiving, according to our role in each project.","Unser Datenschutzkonzept orientiert sich an der EU-Datenschutz-Grundverordnung. Es begleitet Planung, Veröffentlichung und Archivierung entsprechend unserer jeweiligen Rolle.")}</p>
        {privacy.map(([title,copy],i)=><details key={title} open={i===0}><summary><small>0{i+1}</small>{title}<Plus size={19} aria-hidden="true"/></summary><p>{copy}</p></details>)}
        <a className={s.source} href={"https://eur-lex.europa.eu/eli/reg/2016/679/oj/"+(locale==="de"?"deu":"eng")}>{t("查阅 GDPR 法规原文（英文）","Read the GDPR","DSGVO im Wortlaut")} ↗</a>
      </section>
      {figure("events",t("全球峰会、国际展会、品牌营销、体育赛事与文化交流","International event photography","Internationale Veranstaltungsfotografie"),3)}
      <section>
        <h2>{t("全球应用场景","Events we cover","Einsatzbereiche")}</h2>
        <p>{t("国际展会与品牌发布会需要快速交付现场照片，企业会议需要区分内部记录与公开宣传。体育赛事可按赛区和场次组织相册。国际婚礼、毕业典礼和文化交流项目则可以通过多语言页面与相册密码，邀请指定亲友浏览照片。","Exhibitions and launches need fast publishing. Conferences need separate internal and press collections. Organise sports by match or venue. For weddings, graduations and cultural exchanges, invite families through multilingual, password-protected albums.","Messen und Produktstarts erfordern schnelle Veröffentlichungen. Bei Tagungen lassen sich Pressebilder und interne Aufnahmen trennen. Sportfotos werden nach Begegnung sortiert. Für Hochzeiten, Abschlussfeiern und Kulturaustausch eignen sich mehrsprachige, passwortgeschützte Alben.")}</p>
      </section>
      <section>
        <h2>{t("为什么选择 Filmstein？","Why Filmstein?","Warum Filmstein?")}</h2>
        <p>{t("一个项目团队协调多地拍摄，一套品牌规范贯穿交付。德国存储与权限管理方便企业规划数据使用，多语言相册和现场打印让浏览者自行选择喜欢的取片方式。","One team coordinates local shoots under one visual brief. German hosting and access controls help you plan data use. Guests can choose a digital gallery or a physical print.","Ein Team koordiniert alle Standorte mit einem gemeinsamen Bildkonzept. Hosting in Deutschland und Zugriffsrechte erleichtern die Planung. Gäste wählen zwischen Onlinegalerie und Ausdruck.")}</p>
      </section>
      <section className={s.contact}>
        <h2>{t("下一场活动，在哪里见？","Where is your next event?","Wo findet Ihr nächstes Event statt?")}</h2>
        <p>{t("告诉我们活动城市、日期和交付要求，我们将为您制定拍摄方案。","Send the city, dates and delivery requirements for a tailored plan.","Nennen Sie uns Ort, Termin und gewünschte Bildlieferung für ein individuelles Angebot.")}</p>
        <a className={s.cta} href={contact}>info@filmstein.com ↗</a>
      </section>
    </article>
  </main>;
}
