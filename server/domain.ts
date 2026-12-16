import crypto from 'node:crypto';

const MULTI_PART_TLDS = new Set([
  'co.in',
  'org.in',
  'net.in',
  'ac.in',
  'gov.in',
  'firm.in',
  'gen.in',
  'ind.in',
  'co.uk',
  'org.uk',
  'ac.uk',
  'com.au',
  'net.au',
  'org.au',
  'co.nz',
  'com.sg',
  'com.my',
  'com.hk',
  'com.br',
  'co.jp',
  'co.za',
  'com.mx',
  'com.tw',
  'co.il',
  'com.tr',
  'com.ua',
  'com.vn',
  'com.ph',
  'com.ng',
  'co.ke',
  'ae.org',
]);

export const DIRECTORY_DOMAINS = new Set([
  'linkedin.com',
  'shopify.com',
  'shopify.dev',
  'shopifystatus.com',
  'shopify.engineering',
  'shopifyinvestors.com',
  'shop.app',
  'upwork.com',
  'clutch.co',
  'goodfirms.co',
  'goodfirms.com',
  'google.com',
  'withgoogle.com',
  'facebook.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'youtube.com',
  'youtu.be',
  'github.com',
  'gitlab.com',
  'hubspot.com',
  'hubspot.net',
  'webflow.com',
  'webflow.io',
  'salesforce.com',
  'salesforce.org',
  'zoho.com',
  'zohocorp.com',
  'zoho.in',
  'cloudflare.com',
  'w3.org',
  'schema.org',
  'apple.com',
  'microsoft.com',
  'amazon.com',
  'meta.com',
  'fiverr.com',
  'freelancer.com',
  'toptal.com',
  'glassdoor.com',
  'glassdoor.co.in',
  'ambitionbox.com',
  'justdial.com',
  'indiamart.com',
  'sulekha.com',
  'g2.com',
  'capterra.com',
  'trustpilot.com',
  'wikipedia.org',
  'medium.com',
  'crunchbase.com',
  'zoominfo.com',
  'apollo.io',
  'zaubacorp.com',
  'tofler.in',
  'tracxn.com',
  'owler.com',
  'behance.net',
  'dribbble.com',
  'awwwards.com',
  'designrush.com',
  'sortlist.com',
  'agencyvista.com',
  'themanifest.com',
  'yelp.com',
  'reddit.com',
  'quora.com',
  'tiktok.com',
  'pinterest.com',
  'whatsapp.com',
  'wa.me',
  't.me',
  'linktr.ee',
  'bit.ly',
  'tinyurl.com',
  'goo.gl',
  'ow.ly',
  'buff.ly',
  'lnkd.in',
  'fb.me',
  'instagr.am',
  'forms.gle',
  'rb.gy',
  'cutt.ly',
  'shorturl.at',
  'rebrand.ly',
  'vimeo.com',
  'flickr.com',
  'imgur.com',
  'dropbox.com',
  'wordpress.org',
  'creativecommons.org',
  'gravatar.com',
  'googleusercontent.com',
  'gstatic.com',
  'googleapis.com',
  'googletagmanager.com',
  'google-analytics.com',
  'doubleclick.net',
  'jsdelivr.net',
  'unpkg.com',
  'amazonaws.com',
  'cloudfront.net',
  'akamaihd.net',
  'fastly.net',
  'cookiebot.com',
  'onetrust.com',
  'trustarc.com',
  'dmca.com',
  'bbb.org',
  'naukri.com',
  'indeed.com',
  'monsterindia.com',
  'shine.com',
  'foundit.in',
  'example.com',
  'example.org',
  'example.net',
  'test.com',
  'yourcompany.com',
  'yourdomain.com',
  'company.com',
  'domain.com',
  'website.com',
  'placeholder.com',
  'localhost.com',
]);

export function normalizeDomain(rawInput: string): string {
  if (!rawInput || typeof rawInput !== 'string') return '';
  let value = rawInput.trim().toLowerCase();
  if (!value) return '';
  if (/^(?:javascript|data|blob|tel|sms|file):/i.test(value)) return '';

  // Strip surrounding angle brackets, quotes, trailing punctuation
  value = value.replace(/^[<("'`]+|[>)"'`,;]+$/g, '');

  // If email address passed, extract domain
  if (value.includes('@') && !value.includes('://')) {
    const atParts = value.split('@');
    value = atParts[atParts.length - 1] || '';
  }

  // Ensure URL parser gets a scheme
  if (!/^https?:\/\//i.test(value)) {
    value = `https://${value}`;
  }

  let hostname = '';
  try {
    const parsed = new URL(value);
    hostname = parsed.hostname.toLowerCase();
  } catch {
    hostname = rawInput
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .split('/')[0]
      .split('?')[0]
      .split('#')[0]
      .split(':')[0];
  }

  hostname = hostname.replace(/^www\./, '').replace(/\.$/, '');
  if (!hostname || !hostname.includes('.') || /[^a-z0-9.-]/.test(hostname)) {
    return '';
  }

  const labels = hostname.split('.').filter(Boolean);
  if (labels.length < 2) return '';

  const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
  if (MULTI_PART_TLDS.has(lastTwo) && labels.length >= 3) {
    return `${labels[labels.length - 3]}.${lastTwo}`;
  }

  return lastTwo;
}

export const NEWS_MEDIA_AND_EDITORIAL_DOMAINS = new Set([
  // Major Indian news, business, and fintech publications
  'indiatimes.com',
  'timesofindia.com',
  'economictimes.com',
  'livemint.com',
  'mint.com',
  'moneycontrol.com',
  'inc42.com',
  'yourstory.com',
  'entrackr.com',
  'business-standard.com',
  'financialexpress.com',
  'businessworld.in',
  'bwdisrupt.com',
  'expresscomputer.in',
  'techcircle.in',
  'thehindu.com',
  'thehindubusinessline.com',
  'hindustantimes.com',
  'ndtv.com',
  'ndtvprofit.com',
  'cnbctv18.com',
  'businesstoday.in',
  'forbesindia.com',
  'indianexpress.com',
  'outlookindia.com',
  'outlookbusiness.com',
  'news18.com',
  'zeebiz.com',
  'india.com',
  'firstpost.com',
  'scroll.in',
  'theprint.in',
  'thewire.in',
  'deccanherald.com',
  'deccanchronicle.com',
  'newindianexpress.com',
  'timesnownews.com',
  'republicworld.com',
  'abplive.com',
  'aajtak.in',
  'oneindia.com',
  'goodreturns.in',
  'vccircle.com',
  'medianama.com',
  'analyticsindiamag.com',
  'bfsi.economictimes.indiatimes.com',
  'etbfsi.com',
  'the-ken.com',
  'themorningcontext.com',
  'money9.com',
  'bqprime.com',
  // Global news, tech media, and fintech editorial publishers
  'forbes.com',
  'reuters.com',
  'bloomberg.com',
  'cnbc.com',
  'bbc.com',
  'bbc.co.uk',
  'cnn.com',
  'theguardian.com',
  'nytimes.com',
  'washingtonpost.com',
  'wsj.com',
  'ft.com',
  'techcrunch.com',
  'venturebeat.com',
  'theverge.com',
  'wired.com',
  'mashable.com',
  'engadget.com',
  'zdnet.com',
  'cnet.com',
  'businessinsider.com',
  'insider.com',
  'fastcompany.com',
  'hbr.org',
  'inc.com',
  'entrepreneur.com',
  'pymnts.com',
  'finextra.com',
  'fintechfutures.com',
  'fintechnews.sg',
  'techinasia.com',
  'dealstreetasia.com',
  'yahoo.com',
  'msn.com',
  'aol.com',
  // Consumer finance guides, tax/how-to portals, wikis & blogging platforms
  'investopedia.com',
  'nerdwallet.com',
  'bankrate.com',
  'wikihow.com',
  'britannica.com',
  'merriam-webster.com',
  'substack.com',
  'wordpress.com',
  'blogspot.com',
  'blogger.com',
  'ghost.io',
  'tumblr.com',
  'dev.to',
  'hashnode.dev',
  'hashnode.com',
  'taxguru.in',
  'caclubindia.com',
  'geeksforgeeks.org',
  'tutorialspoint.com',
  'javatpoint.com',
  'w3schools.com',
  'stackoverflow.com',
  'stackexchange.com',
  'scribd.com',
  'slideshare.net',
  'academia.edu',
  'researchgate.net',
  'arxiv.org',
  'ssrn.com',
  // Government press, circulars & payment-scheme regulatory portals (not commercial leads)
  'pib.gov.in',
  'rbi.org.in',
  'npci.org.in',
  'bharatbillpay.com',
  'sebi.gov.in',
  'mca.gov.in',
  'incometax.gov.in',
  'gst.gov.in',
  'uidai.gov.in',
  'meity.gov.in',
]);

const ARTICLE_SUBDOMAIN_RE =
  /^(?:blog|blogs|news|newsroom|article|articles|press|media|learn|help|support|docs|kb|knowledge|wiki|community|forum|forums|editorial|magazine|journal|insights|stories|updates)\./i;

const ARTICLE_PATH_SEGMENT_RE =
  /\/(?:blog|blogs|article|articles|news|newsroom|press|press-release|press-releases|story|stories|buzz|editorial|opinion|opinions|guide|guides|how-to|howto|tutorial|tutorials|learn|learning|knowledge-base|knowledgebase|kb|wiki|faq|faqs|help|help-center|support|glossary|resources|whitepaper|whitepapers|ebook|ebooks|post|posts|tag|tags|category|categories|topic|topics|magazine|journal|forum|forums|thread|threads|discussion|discussions|questions|answers|explained|listicle|reviews|compare|comparison|personal-finance|money|markets|economy|industry|banking|finance|fintech|tech-news|s)\/(?:[^/?#]+|$)/i;

const DATE_ARTICLE_PATH_RE = /\/(?:19|20)\d{2}\/(?:0?[1-9]|1[0-2])(?:\/|$)/;
const EDITORIAL_EXTENSION_RE = /\.(?:cms|ece|shtml|amp)(?:[?#]|$)/i;
const NON_ENTITY_ASSET_EXTENSION_RE =
  /\.(?:pdf|docx?|xlsx?|pptx?|zip|rar|tar|gz|jpe?g|png|gif|svg|webp|ico|css|js|mjs|cjs|map|xml|json|mp4|mp3|wav|webm|avi|mov|woff2?|ttf|eot|csv|txt)(?:[?#]|$)/i;

const PERSON_BIO_PATH_ALLOW_RE =
  /\/(?:team|our-team|people|faculty|doctors?|physicians?|clinicians?|leadership|leaders|founders?|speakers?|experts?|practitioners?|consultants?|advisors?|profile|profiles|bio|about|staff|directory\/(?:people|doctors|faculty))\//i;

export function isNewsMediaOrEditorialDomain(domain: string): boolean {
  const clean = normalizeDomain(domain);
  if (!clean) return false;
  if (NEWS_MEDIA_AND_EDITORIAL_DOMAINS.has(clean)) return true;
  if (clean.endsWith('.gov.in') || clean.endsWith('.nic.in')) return true;
  return false;
}

/**
 * Returns true if the full URL clearly points to an editorial article, blog post,
 * news story, how-to guide, glossary, FAQ, forum thread, or static asset/document link
 * rather than a company homepage or a person's official bio/profile page.
 */
export function looksLikeArticleOrEditorialUrl(
  rawUrl: string,
  options?: { personOnly?: boolean; allowMediaDomains?: boolean },
): boolean {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return false;
  if (/^(?:mailto|tel|sms|javascript|data|blob|file):/i.test(trimmed)) return true;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return false;
  }

  const host = parsed.hostname.replace(/^www\./, '').toLowerCase();
  const rootDomain = normalizeDomain(host);
  if (!options?.allowMediaDomains && rootDomain && isNewsMediaOrEditorialDomain(rootDomain)) {
    return true;
  }

  if (ARTICLE_SUBDOMAIN_RE.test(host)) {
    return true;
  }

  const pathname = (parsed.pathname || '/').replace(/\/+$/, '') || '/';
  if (pathname === '/') return false;

  if (NON_ENTITY_ASSET_EXTENSION_RE.test(pathname)) return true;

  // On person-only scopes, allow official bio/team/faculty/doctor profile pages
  if (options?.personOnly && PERSON_BIO_PATH_ALLOW_RE.test(`${pathname}/`)) {
    return false;
  }

  if (EDITORIAL_EXTENSION_RE.test(pathname)) return true;
  if (DATE_ARTICLE_PATH_RE.test(pathname)) return true;
  if (ARTICLE_PATH_SEGMENT_RE.test(`${pathname}/`)) return true;

  // Detect long hyphenated editorial/how-to slugs at any depth (e.g. /how-to-pay-electricity-bill-online-india)
  const segments = pathname.split('/').filter(Boolean);
  const lastSeg = (segments[segments.length - 1] || '')
    .replace(/\.(?:html?|php|aspx?)$/i, '')
    .toLowerCase();
  const hyphenWords = lastSeg.split('-').filter(Boolean);

  if (
    hyphenWords.length >= 4 &&
    /^(?:how-to|what-is|what-are|why-|when-to|top-\d+|\d+-best|\d+-top|\d+-ways|best-|complete-guide|ultimate-guide|guide-to|everything-about|all-about|rbi-|npci-|bbps-|list-of|steps-to|pay-.*-bill)/i.test(
      lastSeg,
    )
  ) {
    return true;
  }

  // Very long multi-word slug (6+ hyphenated words) on an organization URL is almost always an article
  if (!options?.personOnly && hyphenWords.length >= 6) {
    return true;
  }

  return false;
}

export function isDirectoryOrSocialDomain(domain: string): boolean {
  const clean = normalizeDomain(domain);
  if (!clean) return true;
  if (clean.endsWith('.google') || clean === 'about.google') return true;
  return DIRECTORY_DOMAINS.has(clean);
}

export function generateLeadId(domain: string, scopeId?: string, personKey?: string): string {
  const clean = normalizeDomain(domain) || domain.trim().toLowerCase();
  const normalizedScope = (scopeId || '').trim();
  const normalizedPerson = (personKey || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const baseInput =
    normalizedScope && normalizedScope !== 'scope_jpsl_crossborder'
      ? `${normalizedScope}::${clean}`
      : clean;
  const hashInput = normalizedPerson ? `${baseInput}::person::${normalizedPerson}` : baseInput;
  const sha = crypto.createHash('sha256').update(hashInput).digest('hex');
  const numeric = (parseInt(sha.slice(0, 8), 16) % 900000) + 100000;
  return `JPSL-IN-${numeric}-${sha.slice(0, 8)}`;
}

export function extractCompanyNameFromDomain(domain: string): string {
  const clean = normalizeDomain(domain);
  if (!clean) return 'Unknown Organization';
  const base = clean.split('.')[0] || clean;
  return base
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
