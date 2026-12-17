import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BackgroundJobManager } from '../backgroundJobs.ts';
import {
  ALL_BUILTIN_SOURCE_IDS,
  BUILTIN_DISCOVERY_SOURCES,
  ENRICHMENT_HARD_RULES,
  mergeMandatoryBuiltinSources,
  PIPELINE_PHASE_DEFINITIONS,
  PIPELINE_PHASE_SOURCES,
  SCOPE_TEMPLATES,
} from '../../src/shared/catalog.ts';
import {
  normalizePersonalApiKey,
  redactSecret,
  validatePersonalKeyForProvider,
} from '../../src/shared/keyFormats.ts';
import {
  allocateUniqueRuleCode,
  DAILY_EMAIL_TARGET,
  evaluateScopeQualityDeterministic,
  findMatchingRuleForUpdate,
  normalizeRuleCodeKey,
  normalizeSourceUrlKey,
} from '../../src/shared/scopeQuality.ts';
import {
  detectScopeTargetingMode,
  isCrossBorderFxScope,
  looksLikeArticleOrGenericTitle,
  looksLikeBareInstitutionName,
  looksLikeUrlOrLinkLabel,
  matchPersonRoleToCategories,
} from '../../src/shared/scopeMode.ts';
import {
  generateUploadLeadId,
  parseUploadedLeadsText,
  SAMPLE_LEAD_UPLOAD_CSV,
} from '../../src/shared/leadUploadParser.ts';
import {
  evaluateMcpConnectorForScope,
  getApplicableMcpConnectorsForScope,
  getApplicableScopesForConnector,
  resolveMcpToolForStage,
} from '../../src/shared/mcpApplicability.ts';
import {
  diffAccessRights,
  normalizeEmailKey,
  reconcileAccessGrant,
} from '../../src/shared/accessControl.ts';
import {
  computeBulkDeleteSummary,
  selectLeadsForCriteriaReEnrichment,
  selectLeadsForScopeRun,
  shouldExecuteStage4ForLead,
} from '../../src/shared/leadOperations.ts';
import { selectRelevantCrossScopeSources } from '../../src/shared/relevantSources.ts';
import type {
  CustomSourceRecord,
  HarvestScopeRecord,
  LeadContactRecord,
  LeadMasterRecord,
  RunAuditEntryRecord,
} from '../../src/shared/types.ts';
import {
  buildSanitizedRunAuditEntryPayload,
  clampUnicodeStr,
} from '../../src/shared/firestoreSanitizers.ts';
import { apiFetchJson, HtmlResponseError } from '../../src/lib/safeJson.ts';
import {
  detectCompetitorMentionsInEvidence,
  mergeCompetitorTags,
  normalizeCompetitorsList,
  parseCompetitorEntry,
} from '../../src/shared/competitors.ts';
import { normalizeAssistantResponse } from '../assistant.ts';
import { buildObservabilityWorkbook } from '../exporter.ts';
import { buildProductFeatureDocBuffer } from '../productDocGenerator.ts';
import {
  generateLeadId,
  isDirectoryOrSocialDomain,
  isNewsMediaOrEditorialDomain,
  looksLikeArticleOrEditorialUrl,
  normalizeDomain,
} from '../domain.ts';
import { readResponseTextBounded } from '../ssrf.ts';
import { clearTechLogs, getTechLogs, logTechEvent, runWithTechLogContext } from '../techLogger.ts';
import {
  getServerEnrichmentIntegrationFlags,
  resolveServerEnrichmentKey,
  runWithServerEnrichmentConfig,
} from '../enrichmentContext.ts';
import {
  applyServerPersonaStepDown,
  resolveSafeWorkspacePath,
  type VerifiedWorkspaceCaller,
} from '../workspaceAccess.ts';
import {
  discoverContactSubpathsFromHtml,
  extractContactUsSignalsFromHtml,
  extractEmails,
  extractLinkedInHandle,
  extractPhones,
  extractStatutoryIdentifiers,
  extractTurnoverMentions,
  isPersonalLinkedInUrl,
  normalizeLinkedInUrl,
  normalizePhoneCandidate,
} from '../crawler.ts';
import {
  buildCandidateDedupeKey,
  buildExcludedDomainSet,
  detectAndExtractFromResponseBody,
  discoverCandidates,
  extractGooglePartnerCandidatesFromHtml,
  filterCandidateForScope,
  parseExternalJsonResponse,
  parseManualDomainInput,
  runCustomSource,
  runCustomSourceWithMeta,
  selectBalancedCandidates,
} from '../discovery.ts';
import {
  computeJpslValueMath,
  computeScopeValueMath,
  ensureMinimumQualifiedContacts,
  filterTargetRole,
  generateEmailPatterns,
  isNonActiveCompanyStatus,
  normalizeStrictMcaReport,
  pickStrongerEmailEvidence,
  resolveTargetRoleForScope,
} from '../enricher.ts';
import {
  isLikelyBounceOrNoiseEmail,
  verifyAndRankLeadEmails,
} from '../emailVerifier.ts';
import ExcelJS from 'exceljs';
import { buildCompanyContactRows } from '../../src/shared/companyContacts.ts';
import { assignDeterministicTier, preScreenLeadDeterministic } from '../evaluator.ts';
import { buildExportWorkbook } from '../exporter.ts';
import {
  classifyForumSourceLabel,
  matchPersonalLinkedInUrlForName,
  parseLinkedInPersonFromSnippet,
  parsePublicForumSearchHtml,
  parseRedditSearchJson,
} from '../forumScraper.ts';
import { extractJsonFromModelText } from '../gemini.ts';
import { assertSafeOutboundUrl, isBlockedIpAddress } from '../ssrf.ts';
import {
  buildDeterministicScopeImprovement,
  classifyImprovementIntents,
  filterVerifiedWorkingSourceUrls,
  mergeScopeRuleUpdates,
  normalizeScopeBlueprint,
} from '../scopeArchitect.ts';
import {
  getTinyFishActiveCount,
  parseTinyFishEnrichmentResult,
  runWithTinyFishSingleInstance,
} from '../tinyfish.ts';

test('Domain normalization handles multi-part ccTLDs and deterministic IDs', () => {
  assert.equal(normalizeDomain('https://www.AgencyOne.co.in/about?ref=1'), 'agencyone.co.in');
  assert.equal(normalizeDomain('hello@studio.com.au'), 'studio.com.au');
  assert.equal(normalizeDomain('sub.example.com:8080/pricing'), 'example.com');
  assert.equal(isDirectoryOrSocialDomain('linkedin.com'), true);
  assert.equal(isDirectoryOrSocialDomain('acme-digital.in'), false);
  const id1 = generateLeadId('https://www.acme-digital.in/');
  const id2 = generateLeadId('acme-digital.in');
  assert.equal(id1, id2);
  assert.match(id1, /^JPSL-IN-\d{6}-[a-f0-9]{8}$/);
});

test('SSRF guard blocks private, loopback, metadata, and non-HTTP URLs', async () => {
  assert.equal(isBlockedIpAddress('127.0.0.1'), true);
  assert.equal(isBlockedIpAddress('10.20.30.40'), true);
  assert.equal(isBlockedIpAddress('169.254.169.254'), true);
  assert.equal(isBlockedIpAddress('192.168.1.5'), true);
  assert.equal(isBlockedIpAddress('100.64.0.1'), true);
  assert.equal(isBlockedIpAddress('8.8.8.8'), false);
  await assert.rejects(() => assertSafeOutboundUrl('http://localhost:3000/api/health'));
  await assert.rejects(() => assertSafeOutboundUrl('http://169.254.169.254/latest/meta-data/'));
  await assert.rejects(() => assertSafeOutboundUrl('file:///etc/passwd'));
});

test('Strict role filtering accepts executive/finance roles and drops non-target roles', () => {
  assert.equal(filterTargetRole('Co-Founder & CEO'), 'Founder / Co-Founder');
  assert.equal(filterTargetRole('Chief Financial Officer'), 'CFO');
  assert.equal(filterTargetRole('VP Finance'), 'Finance Head');
  assert.equal(filterTargetRole('Managing Director'), 'Managing Director');
  assert.equal(filterTargetRole('Head of Growth Marketing'), null);
  assert.equal(filterTargetRole('HR Manager'), null);
  assert.equal(filterTargetRole('Creative Director'), null);
  assert.equal(filterTargetRole('Founder & Creative Director'), 'Founder / Co-Founder');
});

test('Commercial JPSL FX value math calculates expected savings and purpose codes', () => {
  const math = computeJpslValueMath({
    estimatedHeadcount: 21,
    estimatedTicketUsd: 5000,
    icpSegment: 'ICP-04a',
  });
  assert.equal(math.invoiceCountPerMonth, 6);
  assert.equal(math.monthlyVolumeUsd, 30000);
  assert.equal(math.legacyBankMonthlyCostUsd, Math.round(30000 * 0.0275 + 6 * 35));
  assert.equal(math.jpslMonthlyCostUsd, Math.round(30000 * 0.0075));
  assert.equal(math.purposeCode, 'P1007');
  assert.ok(math.annualSavingsUsd > 0);
  assert.equal(math.annualSavingsInr, Math.round(math.annualSavingsUsd * 84.5));
});

test('Deterministic pre-screen isolates default scope heuristics from custom scopes', () => {
  const zeroPage = preScreenLeadDeterministic({
    domain: 'unreachable.in',
    companyName: 'Unreachable',
    pages: [],
    scopeId: 'scope_jpsl_crossborder',
  });
  assert.equal(zeroPage?.qualificationTier, 'TIER_3_REVIEW');

  const retailPages = [
    {
      url: 'https://shopindia.in/',
      subpath: '/',
      httpStatus: 200,
      sha256Hash: 'abc',
      pageTitle: 'Shop India',
      extractedTextClean: 'Add to cart. Cash on delivery. Free shipping across India. ₹999',
      emails: [],
      phones: [],
      currencies: ['INR (₹)'],
      techStack: ['Shopify'],
      legalMentions: [],
    },
  ];

  const defaultHit = preScreenLeadDeterministic({
    domain: 'shopindia.in',
    companyName: 'Shop India',
    pages: retailPages,
    scopeId: 'scope_jpsl_crossborder',
  });
  assert.equal(defaultHit?.qualificationTier, 'TIER_4_FAIL');
  assert.deepEqual(defaultHit?.triggeredExclusions, ['E1']);

  const customScopeBypass = preScreenLeadDeterministic({
    domain: 'shopindia.in',
    companyName: 'Shop India',
    pages: retailPages,
    scopeId: 'scope_vendor_compliance',
  });
  assert.equal(customScopeBypass, null);
});

test('Deterministic tier assignment honors disabled gates and G4 overcap routing', () => {
  const tier2 = assignDeterministicTier({
    parsed: {
      icpSegment: 'ICP-04b',
      g1Pass: true,
      g2Pass: true,
      g3Pass: true,
      g4Pass: false,
      g5Pass: true,
      g6Pass: true,
      g7Pass: true,
      triggeredExclusions: [],
      matchedSignals: ['S1', 'S2', 'S4'],
    },
    activeRules: [],
  });
  assert.equal(tier2.qualificationTier, 'TIER_2_OVERCAP');
  assert.equal(tier2.isQualified, true);
});

test('Manual batch parser and custom MANUAL_LIST connector normalize and dedupe', async () => {
  const parsed = parseManualDomainInput(
    'Alpha Studio | https://www.alpha-studio.in\nBeta Labs | beta-labs.co.in, linkedin.com/company/foo, alpha-studio.in',
  );
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].domain, 'alpha-studio.in');
  assert.equal(parsed[1].domain, 'beta-labs.co.in');

  const customOut = await runCustomSource(
    {
      sourceId: 'cs1',
      name: 'Manual Test',
      accessPattern: 'MANUAL_LIST',
      endpointUrl: '',
      jsonArrayPath: '',
      jsonWebsiteField: '',
      jsonNameField: '',
      jsonCityField: '',
      cssLinkSelector: '',
      manualListText: 'Gamma Digital | gamma-digital.com',
    },
    5,
  );
  assert.equal(customOut.length, 1);
  assert.equal(customOut[0].domain, 'gamma-digital.com');
});

test('Safe external JSON parser rejects HTML error responses cleanly', async () => {
  const fakeRes = new Response('<!doctype html><html><body>502 Bad Gateway</body></html>', {
    status: 502,
    headers: { 'content-type': 'text/html' },
  });
  await assert.rejects(() => parseExternalJsonResponse(fakeRes, 'TestAPI'), /HTTP 502/);
});

test('Personal key validation supports latest Gemini AQ.* / AIza* and Claude API / OAuth keys + redaction', () => {
  assert.equal(normalizePersonalApiKey('  "Bearer AQ.testkey1234567890"  '), 'AQ.testkey1234567890');
  assert.equal(validatePersonalKeyForProvider('AQ.AbCdEfGhIjKlMnOpQr', 'gemini').valid, true);
  assert.equal(validatePersonalKeyForProvider('AIzaSyA1234567890123456', 'gemini').valid, true);
  assert.equal(validatePersonalKeyForProvider('sk-ant-api03-1234567890abcdef', 'claude').valid, true);
  assert.equal(validatePersonalKeyForProvider('sk-ant-oat01-1234567890abcdef', 'claude').valid, true);

  // Admin key blocked
  assert.equal(validatePersonalKeyForProvider('sk-ant-admin01-1234567890', 'claude').valid, false);

  // Cross-provider suggestion
  const mismatch = validatePersonalKeyForProvider('AQ.AbCdEfGhIjKlMnOpQr', 'claude');
  assert.equal(mismatch.valid, false);
  assert.equal(mismatch.suggestedProvider, 'gemini');

  // Redaction
  const redacted = redactSecret('Error with AQ.SecretToken123456 and sk-ant-api03-SecretClaude1234');
  assert.ok(!redacted.includes('SecretToken123456'));
  assert.ok(!redacted.includes('SecretClaude1234'));
});

test('ExcelJS exporter produces valid two-sheet XLSX buffer', async () => {
  const buf = await buildExportWorkbook([], []);
  assert.ok(Buffer.isBuffer(buf));
  assert.ok(buf.length > 500);
});

test('All 18 built-in sources (including Clutch, DesignRush, TheCompanyCheck, ZaubaCorp) and 6-stage catalog are configured', () => {
  assert.equal(BUILTIN_DISCOVERY_SOURCES.length, 18);
  assert.equal(ALL_BUILTIN_SOURCE_IDS.length, 18);
  assert.ok(ALL_BUILTIN_SOURCE_IDS.includes('clutch_agencies_in'));
  assert.ok(ALL_BUILTIN_SOURCE_IDS.includes('designrush_agencies_in'));
  assert.ok(ALL_BUILTIN_SOURCE_IDS.includes('thecompanycheck_in'));
  assert.ok(ALL_BUILTIN_SOURCE_IDS.includes('zaubacorp_mca_in'));
  assert.equal(Object.keys(SCOPE_TEMPLATES).length, 4);
  for (const tpl of Object.values(SCOPE_TEMPLATES)) {
    assert.equal(tpl.defaultSources.length, 18);
    for (const id of ALL_BUILTIN_SOURCE_IDS) {
      assert.ok(tpl.defaultSources.includes(id), `Template ${tpl.key} missing ${id}`);
    }
  }
  const merged = mergeMandatoryBuiltinSources(['custom_src_1']);
  assert.equal(merged.length, 19);
  assert.ok(merged.includes('custom_src_1'));

  assert.equal(PIPELINE_PHASE_DEFINITIONS.length, 6);
  assert.ok(PIPELINE_PHASE_SOURCES.length >= 20);
  assert.ok(ENRICHMENT_HARD_RULES.length >= 4);
});

test('Google Partner Registry HTML/JSON parser extracts real agencies and skips excluded/google domains', () => {
  const sampleHtml = `<!doctype html><html><head>
    <script type="application/ld+json">
      [{"name":"Peak Performance Digital","websiteUrl":"https://www.peakdigital.in/","city":"Bengaluru"},
       {"name":"Already Harvested Firm","websiteUrl":"https://already-seen.co.in/","city":"Mumbai"}]
    </script>
    <script>
      window.__STATE__ = {"partners":[{"partnerName":"Vertex Ads India","partnerWebsite":"https://vertexads.com","locality":"Pune"}]};
    </script>
  </head><body>
    <a href="/details?id=12345">Google Partner Profile</a>
    <a href="https://partnersdirectory.withgoogle.com/partners/999">Premier Profile</a>
    <a href="https://www.google.com/ads">Google Ads</a>
    <a href="https://orionmedia.in">Orion Media</a>
  </body></html>`;

  const excludedSet = buildExcludedDomainSet(['https://www.already-seen.co.in/about']);
  const { candidates, profileUrls } = extractGooglePartnerCandidatesFromHtml({
    html: sampleHtml,
    pageUrl: 'https://partnersdirectory.withgoogle.com/?country=IN',
    sourceId: 'google_partners_in_all',
    sourceName: 'Google Partners India (All Agencies)',
    excludedSet,
  });

  const domains = candidates.map((c) => c.domain);
  assert.ok(domains.includes('peakdigital.in'));
  assert.ok(domains.includes('vertexads.com'));
  assert.ok(domains.includes('orionmedia.in'));
  assert.ok(!domains.includes('already-seen.co.in'));
  assert.ok(!domains.includes('google.com'));
  assert.equal(profileUrls.length, 2);
});

test('Phone normalization and turnover extractor parse Indian mobiles, tel links, and revenue ranges', () => {
  assert.equal(normalizePhoneCandidate('9876543210'), '+91 98765 43210');
  assert.equal(normalizePhoneCandidate('+91-98201 12345'), '+91 98201 12345');
  assert.equal(normalizePhoneCandidate('09811122334'), '+91 98111 22334');
  assert.equal(normalizePhoneCandidate('tel:+919900112233'), '+91 99001 12233');
  assert.equal(normalizePhoneCandidate('2025-12-31'), null);

  const phones = extractPhones(
    'Reach our Bengaluru desk on +91 98450 11223 or 9900112233. Founded in 2020-01-15.',
  );
  assert.ok(phones.includes('+91 98450 11223'));
  assert.ok(phones.includes('+91 99001 12233'));

  const turnovers = extractTurnoverMentions(
    'Acme Digital Pvt Ltd reported annual turnover of INR 10 Cr - 25 Cr in FY24 and estimated revenue $4.5M.',
  );
  assert.ok(turnovers.length >= 1);
  assert.ok(turnovers.some((t) => /10\s*Cr/i.test(t) || /\$4\.5M/i.test(t)));
});

test('Public forum HTML parser extracts ZaubaCorp/Tofler/IndiaMART/Clutch emails, phones, and turnover', () => {
  assert.equal(
    classifyForumSourceLabel('https://www.zaubacorp.com/company/ACME/U12345'),
    'ZaubaCorp (MCA)',
  );
  assert.equal(
    classifyForumSourceLabel('https://www.tofler.in/acme-digital/company/U12345'),
    'Tofler Financials',
  );
  assert.equal(
    classifyForumSourceLabel('https://www.indiamart.com/acme-digital/'),
    'IndiaMART B2B',
  );
  assert.equal(classifyForumSourceLabel('https://clutch.co/profile/acme-digital'), 'Clutch.co');

  const sampleForumHtml = `<!doctype html><html><body>
    <div class="result">
      <a class="result__a" href="https://www.tofler.in/acme-digital/company/U72900KA2019PTC123456">
        Acme Digital Private Limited - Revenue & Directors | Tofler
      </a>
      <div class="result__snippet">
        CIN U72900KA2019PTC123456. Operating revenue range is INR 5 Cr - 25 Cr. Contact founders@acmedigital.in or +91 98450 55443.
      </div>
    </div>
    <div class="result">
      <a class="result__a" href="https://www.indiamart.com/acme-digital/">
        Acme Digital - Bengaluru | IndiaMART
      </a>
      <div class="result__snippet">
        Annual Turnover: Rs 12 Crore. Call 9880112233 or email sales@acmedigital.in.
      </div>
    </div>
  </body></html>`;

  const parsed = parsePublicForumSearchHtml(sampleForumHtml, 'Public Forum');
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].forumName, 'Tofler Financials');
  assert.equal(parsed[1].forumName, 'IndiaMART B2B');

  const combined = parsed.map((p) => `${p.title} ${p.snippet}`).join('\n');
  assert.ok(extractEmails(combined).includes('founders@acmedigital.in'));
  assert.ok(extractEmails(combined).includes('sales@acmedigital.in'));
  assert.ok(extractPhones(combined).includes('+91 98450 55443'));
  assert.ok(extractPhones(combined).includes('+91 98801 12233'));
  assert.ok(extractTurnoverMentions(combined).length >= 1);
});

test('Resilient JSON extractor handles markdown fences, trailing commas, and truncated arrays', () => {
  const withTrailing = '```json\n{"legalName": "Acme Pvt Ltd", "annualTurnover": "INR 5 Cr - 25 Cr",}\n```';
  const obj = extractJsonFromModelText<{ legalName: string; annualTurnover: string }>(withTrailing);
  assert.equal(obj.legalName, 'Acme Pvt Ltd');
  assert.equal(obj.annualTurnover, 'INR 5 Cr - 25 Cr');

  const truncated = '[{"companyName":"Alpha","domain":"alpha.in"},{"companyName":"Beta","domain":"beta.in"},{"companyName":"CutOff';
  const arr = extractJsonFromModelText<Array<{ companyName: string; domain: string }>>(truncated);
  assert.equal(arr.length, 2);
  assert.equal(arr[1].domain, 'beta.in');
});

test('Contact Us HTML extractor discovers subpaths, phones, WhatsApp, emails, LinkedIn, Google Business, and team cards', () => {
  const navHtml = `<!doctype html><html><body>
    <nav>
      <a href="/about-us">About Us</a>
      <a href="/reach-us">Contact Us</a>
      <a href="/our-leadership">Leadership Team</a>
      <a href="https://external.com/contact">External</a>
    </nav>
  </body></html>`;

  const discovered = discoverContactSubpathsFromHtml(navHtml, 'https://acmedigital.in');
  assert.equal(discovered[0], '/reach-us');
  assert.ok(discovered.includes('/our-leadership'));
  assert.ok(discovered.includes('/about-us'));
  assert.ok(!discovered.some((p) => p.includes('external')));

  const contactHtml = `<!doctype html><html><body>
    <header>
      <a href="mailto:hello@acmedigital.in">hello@acmedigital.in</a>
      <a href="tel:+919820112233">Call Us</a>
      <a href="https://wa.me/919845099887">WhatsApp Desk</a>
      <a href="https://www.linkedin.com/company/acme-digital-india/">LinkedIn</a>
      <a href="https://maps.app.goo.gl/AbCdEf12345">Find us on Google Maps</a>
    </header>
    <section>
      <article>
        <h3>Rohan Kulkarni</h3>
        <p>Co-Founder & CEO</p>
        <a href="mailto:rohan@acmedigital.in">rohan@acmedigital.in</a>
        <a href="https://www.linkedin.com/in/rohan-kulkarni-acme">LinkedIn Profile</a>
      </article>
    </section>
  </body></html>`;

  const signals = extractContactUsSignalsFromHtml(contactHtml, 'https://acmedigital.in/contact-us');
  assert.ok(signals.emails.includes('hello@acmedigital.in'));
  assert.ok(signals.emails.includes('rohan@acmedigital.in'));
  assert.ok(signals.phones.includes('+91 98201 12233'));
  assert.ok(signals.phones.includes('+91 98450 99887'));
  assert.ok(signals.linkedinCompanyUrls.includes('https://www.linkedin.com/company/acme-digital-india'));
  assert.ok(signals.linkedinProfileUrls.includes('https://www.linkedin.com/in/rohan-kulkarni-acme'));
  assert.ok(signals.googleBusinessUrls.includes('https://maps.app.goo.gl/AbCdEf12345'));
  assert.equal(signals.contactPeople.length, 1);
  assert.equal(signals.contactPeople[0].fullName, 'Rohan Kulkarni');
  assert.equal(signals.contactPeople[0].email, 'rohan@acmedigital.in');
});

test('ensureMinimumQualifiedContacts attaches missing channels and guarantees at least one contact for qualified leads', () => {
  // Case 1: Executive contact exists -> enriches missing phone, LinkedIn, and Contact Us/Google notes
  const enrichedExec = ensureMinimumQualifiedContacts({
    companyName: 'Acme Digital',
    domain: 'acmedigital.in',
    mxValid: true,
    existingContacts: [
      {
        fullName: 'Rohan Kulkarni',
        rawTitle: 'Co-Founder & CEO',
        normalizedRole: 'Founder / Co-Founder',
        din: '',
        email: 'rohan@acmedigital.in',
        emailConfidence: 'verified',
        mxValid: true,
        phone: '',
        linkedinUrl: '',
        sourceNote: 'Website Team Page',
      },
    ],
    companyEmails: ['hello@acmedigital.in'],
    companyPhones: ['+91 98201 12233'],
    linkedinCompanyUrl: 'https://www.linkedin.com/company/acme-digital-india',
    googleBusinessUrl: 'https://maps.app.goo.gl/AbCdEf12345',
    contactPageUrl: 'https://acmedigital.in/contact-us',
  });

  assert.equal(enrichedExec.length, 1);
  assert.equal(enrichedExec[0].phone, '+91 98201 12233');
  assert.equal(enrichedExec[0].linkedinUrl, 'https://www.linkedin.com/company/acme-digital-india');
  assert.ok(enrichedExec[0].sourceNote.includes('Contact Us: https://acmedigital.in/contact-us'));
  assert.ok(enrichedExec[0].sourceNote.includes('Google Contacts/Maps: https://maps.app.goo.gl/AbCdEf12345'));

  // Case 2: Zero executive contacts -> falls back to Contact Us named person
  const fromTeamFallback = ensureMinimumQualifiedContacts({
    companyName: 'Beta Cloud',
    domain: 'betacloud.in',
    mxValid: true,
    existingContacts: [],
    fallbackPeople: [
      {
        fullName: 'Priya Menon',
        rawTitle: 'Client Partnerships Lead',
        email: 'priya@betacloud.in',
        phone: '+91 99001 44556',
        linkedinUrl: 'https://www.linkedin.com/in/priya-menon',
      },
    ],
    companyEmails: ['contact@betacloud.in'],
    companyPhones: ['+91 99001 44556'],
    linkedinCompanyUrl: 'https://www.linkedin.com/company/beta-cloud',
    contactPageUrl: 'https://betacloud.in/contact',
  });

  assert.equal(fromTeamFallback.length, 1);
  assert.equal(fromTeamFallback[0].fullName, 'Priya Menon');
  assert.equal(fromTeamFallback[0].email, 'priya@betacloud.in');
  assert.equal(fromTeamFallback[0].phone, '+91 99001 44556');

  // Case 3: No people at all -> guarantees Company Contact Desk with available channels
  const fromDeskFallback = ensureMinimumQualifiedContacts({
    companyName: 'Gamma Works',
    domain: 'gammaworks.in',
    mxValid: true,
    existingContacts: [],
    fallbackPeople: [],
    companyEmails: ['hello@gammaworks.in'],
    companyPhones: ['+91 98111 22334'],
    linkedinCompanyUrl: 'https://www.linkedin.com/company/gamma-works',
    googleBusinessUrl: 'https://g.page/gamma-works-bengaluru',
    contactPageUrl: 'https://gammaworks.in/contact-us',
  });

  assert.equal(fromDeskFallback.length, 1);
  assert.equal(fromDeskFallback[0].fullName, 'Gamma Works Contact Desk');
  assert.equal(fromDeskFallback[0].email, 'hello@gammaworks.in');
  assert.equal(fromDeskFallback[0].phone, '+91 98111 22334');
  assert.equal(fromDeskFallback[0].linkedinUrl, 'https://www.linkedin.com/company/gamma-works');
});

test('Backend source auto-detection handles JSON API, XML Sitemap, HTML Directory, and Manual List without config', async () => {
  const baseSource = { sourceId: 'auto_src', name: 'Auto Directory' };

  // 1. Nested JSON without jsonArrayPath
  const jsonBody = JSON.stringify({
    status: 'ok',
    data: {
      agencies: [
        { companyName: 'Nova Growth', websiteUrl: 'https://novagrowth.in', city: 'Bengaluru' },
        { companyName: 'Apex Pixels', homepage: 'https://apexpixels.co.in', location: 'Pune' },
      ],
    },
  });
  const jsonRes = detectAndExtractFromResponseBody({
    body: jsonBody,
    contentType: 'application/json',
    url: 'https://directory.example/api/agencies',
    source: baseSource,
    limit: 20,
    seen: new Set(),
  });
  assert.equal(jsonRes.detectedPattern, 'JSON_API');
  assert.equal(jsonRes.candidates.length, 2);
  assert.equal(jsonRes.candidates[0].domain, 'novagrowth.in');

  // 2. XML Sitemap
  const xmlBody = `<?xml version="1.0" encoding="UTF-8"?>
    <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
      <url><loc>https://kestrelstudio.in/</loc></url>
      <url><loc>https://solarisagency.com/</loc></url>
    </urlset>`;
  const xmlRes = detectAndExtractFromResponseBody({
    body: xmlBody,
    contentType: 'application/xml',
    url: 'https://directory.example/sitemap.xml',
    source: baseSource,
    limit: 20,
    seen: new Set(),
  });
  assert.equal(xmlRes.detectedPattern, 'XML_SITEMAP');
  assert.equal(xmlRes.candidates.length, 2);
  assert.equal(xmlRes.candidates[0].domain, 'kestrelstudio.in');

  // 3. HTML Directory with JSON-LD + outbound anchors
  const htmlBody = `<!doctype html><html><head>
    <script type="application/ld+json">
      [{"@type":"Organization","name":"Orion Digital","url":"https://oriondigital.in"}]
    </script>
  </head><body>
    <a href="https://cobaltlabs.co.in">Cobalt Labs</a>
    <a href="https://directory.example/about">Internal Link</a>
  </body></html>`;
  const htmlRes = detectAndExtractFromResponseBody({
    body: htmlBody,
    contentType: 'text/html',
    url: 'https://directory.example/agencies',
    source: baseSource,
    limit: 20,
    seen: new Set(),
  });
  assert.equal(htmlRes.detectedPattern, 'SSR_HTML');
  assert.equal(htmlRes.candidates.length, 2);
  assert.ok(htmlRes.candidates.some((c) => c.domain === 'oriondigital.in'));
  assert.ok(htmlRes.candidates.some((c) => c.domain === 'cobaltlabs.co.in'));

  // 4. Manual list without specifying accessPattern
  const manualRes = await runCustomSourceWithMeta({
    sourceId: 'manual_auto',
    name: 'Pasted List',
    manualListText: 'Verve Studio | https://vervestudio.in\nzenithworks.co.in',
  });
  assert.equal(manualRes.detectedPattern, 'MANUAL_LIST');
  assert.equal(manualRes.candidates.length, 2);
});

test('Stage 4 email patterns, Stage 5 strict confidence ranking, and TheCompanyCheck/DesignRush labels work', () => {
  const patterns = generateEmailPatterns('Rohan Kulkarni', 'https://www.acmedigital.in/');
  assert.ok(patterns.includes('rohan.kulkarni@acmedigital.in'));
  assert.ok(patterns.includes('rohankulkarni@acmedigital.in'));
  assert.ok(patterns.includes('r.kulkarni@acmedigital.in'));
  assert.ok(patterns.includes('rohan@acmedigital.in'));

  // Never overwrite stronger verified evidence with weaker unverified or accept_all
  const keptVerified = pickStrongerEmailEvidence(
    { email: 'rohan@acmedigital.in', confidence: 'verified' },
    { email: 'rohan.kulkarni@acmedigital.in', confidence: 'accept_all' },
  );
  assert.equal(keptVerified.email, 'rohan@acmedigital.in');
  assert.equal(keptVerified.confidence, 'verified');

  // Accept stronger evidence when upgrading from unverified to accept_all (never to verified artificially)
  const upgradedToAcceptAll = pickStrongerEmailEvidence(
    { email: 'rohan.kulkarni@acmedigital.in', confidence: 'unverified' },
    { email: 'rohan@acmedigital.in', confidence: 'accept_all' },
  );
  assert.equal(upgradedToAcceptAll.confidence, 'accept_all');

  assert.equal(
    classifyForumSourceLabel('https://www.thecompanycheck.com/company/acme-digital/U12345'),
    'TheCompanyCheck (India Registry)',
  );
  assert.equal(
    classifyForumSourceLabel('https://www.designrush.com/agency/profile/acme-digital'),
    'DesignRush',
  );
});

test('extractStatutoryIdentifiers parses legal entity names, 21-char CIN, LLPIN, GSTIN, and PAN (chars 3-12)', () => {
  const footerAndTermsText = `
    © 2026 Operated by Horizon Cloudworks Private Limited.
    CIN: U72900KA2019PTC123456 | GSTIN: 29AABCH1234F1Z5
    Partner Entity: Apex Advisory LLP (LLPIN: AAF-4821)
    Invalid CIN: U12345KA2019PTC123 (must be rejected)
  `;
  const res = extractStatutoryIdentifiers(footerAndTermsText);
  assert.ok(res.legalNames.some((n) => /Horizon Cloudworks Private Limited/i.test(n)));
  assert.ok(res.legalNames.some((n) => /Apex Advisory LLP/i.test(n)));
  assert.deepEqual(res.cins, ['U72900KA2019PTC123456']);
  assert.deepEqual(res.llpins, ['AAF-4821']);
  assert.deepEqual(res.gstins, ['29AABCH1234F1Z5']);
  assert.deepEqual(res.pans, ['AABCH1234F']);
});

test('normalizeStrictMcaReport enforces Indian MCA accuracy rules, confidence levels, and non-Active flags', () => {
  // 1. HIGH confidence when CIN is printed on the company website + GSTIN->PAN derivation + strict 8-digit DIN
  const highRes = normalizeStrictMcaReport({
    leadName: 'Horizon Cloud',
    website: 'https://horizoncloud.in',
    ai: {
      legal_name: 'Horizon Cloudworks Private Limited',
      entity_type: 'Pvt Ltd',
      cin: 'U72900KA2019PTC123456',
      gstin: '29AABCH1234F1Z5',
      company_status: 'Active',
      incorporation_date: '2019-06-14',
      roc: 'RoC-Bangalore',
      company_class: 'Private',
      authorised_capital_inr: 1000000,
      paid_up_capital_inr: 500000,
      registered_address: 'Indiranagar, Bengaluru, Karnataka 560038',
      state: 'Karnataka',
      nic_code: '62013',
      industry: 'Computer programming activities',
      mca_email: 'compliance@horizoncloud.in',
      directors: [
        { name: 'Arjun Mehta', din: '08451234', designation: 'Director' },
        { name: 'Neha Rao', din: '1234', designation: 'Director' }, // malformed DIN must be blanked
      ],
      confidence: 'MEDIUM', // should upgrade to HIGH because CIN is on company's own website
    },
    websiteStatutory: {
      legalName: 'Horizon Cloudworks Private Limited',
      legalNameSourceUrl: 'https://horizoncloud.in/terms',
      cin: 'U72900KA2019PTC123456',
      cinSourceUrl: 'https://horizoncloud.in/terms',
      gstin: '29AABCH1234F1Z5',
      pan: 'AABCH1234F',
    },
  });

  assert.equal(highRes.report.confidence, 'HIGH');
  assert.equal(highRes.report.cin, 'U72900KA2019PTC123456');
  assert.equal(highRes.report.pan, 'AABCH1234F');
  assert.equal(highRes.report.sources.legal_name, 'https://horizoncloud.in/terms');
  assert.equal(highRes.report.sources.cin, 'https://horizoncloud.in/terms');
  assert.equal(highRes.report.authorised_capital_inr, 1000000);
  assert.equal(highRes.report.paid_up_capital_inr, 500000);
  assert.equal(highRes.report.directors[0].din, '08451234');
  assert.equal(highRes.report.directors[1].din, '');
  assert.equal(highRes.statusFlagged, false);

  // 2. LOW confidence MUST clear CIN and preserve candidates list
  const lowRes = normalizeStrictMcaReport({
    leadName: 'Nova Studio',
    website: 'https://novastudio.in',
    ai: {
      legal_name: 'Nova Studio', // brand name copy without legal suffix must not be assumed legal_name
      cin: 'U74999MH2018PTC987654',
      confidence: 'LOW',
      candidates: [
        {
          legal_name: 'Nova Digital Studio Private Limited',
          cin: 'U74999MH2018PTC987654',
          reason: 'Name matches partially, Mumbai ROC unconfirmed',
        },
      ],
    },
  });

  assert.equal(lowRes.report.confidence, 'LOW');
  assert.equal(lowRes.report.cin, '');
  assert.equal(lowRes.report.llpin, '');
  assert.equal(lowRes.report.legal_name, '');
  assert.equal(lowRes.report.candidates.length, 1);
  assert.equal(lowRes.report.candidates[0].cin, 'U74999MH2018PTC987654');

  // 3. Non-Active company status MUST be flagged + malformed/guessed CIN rejected
  assert.equal(isNonActiveCompanyStatus('Active'), false);
  assert.equal(isNonActiveCompanyStatus('Strike Off'), true);
  assert.equal(isNonActiveCompanyStatus('Under Liquidation'), true);

  const flaggedRes = normalizeStrictMcaReport({
    leadName: 'Dormant Works',
    website: 'https://dormantworks.in',
    ai: {
      legal_name: 'Dormant Works Private Limited',
      cin: 'INVALID-CIN-999',
      company_status: 'Strike Off',
      authorised_capital_inr: null,
      paid_up_capital_inr: null,
      confidence: 'MEDIUM',
    },
  });

  assert.equal(flaggedRes.report.cin, '');
  assert.equal(flaggedRes.report.authorised_capital_inr, null);
  assert.equal(flaggedRes.report.paid_up_capital_inr, null);
  assert.equal(flaggedRes.statusFlagged, true);
});

test('parseTinyFishEnrichmentResult parses resultJson/result payloads, validates MCA IDs, and sanitizes URLs', () => {
  const parsed = parseTinyFishEnrichmentResult(
    {
      status: 'COMPLETED',
      resultJson: {
        legal_name: 'Kestrel Digital Solutions Private Limited',
        legal_name_source_url: 'https://kestreldigital.in/terms',
        cin: 'U72900MH2020PTC345678',
        cin_source_url: 'https://kestreldigital.in/terms',
        gstin: '27AABCK4321D1Z9',
        annual_turnover: 'INR 15 Cr',
        contact_page_url: 'https://kestreldigital.in/contact-us',
        emails: ['founders@kestreldigital.in'],
        phones: ['9820112233'],
        linkedin_company_url: 'https://www.linkedin.com/company/kestrel-digital/',
        google_business_url: 'https://maps.app.goo.gl/XyZ12345',
        directors: [
          { name: 'Meera Nair', din: '09123456', designation: 'Managing Director' },
          { name: 'Fake Din', din: '99', designation: 'Director' },
        ],
        people: [
          {
            fullName: 'Meera Nair',
            title: 'Co-Founder & MD',
            email: 'meera@kestreldigital.in',
            phone: '+91-9820112233',
            linkedinUrl: 'javascript:alert(1)',
          },
        ],
      },
    },
    'https://kestreldigital.in',
  );

  assert.ok(parsed);
  assert.equal(parsed.used, true);
  assert.equal(parsed.legalName, 'Kestrel Digital Solutions Private Limited');
  assert.equal(parsed.cin, 'U72900MH2020PTC345678');
  assert.equal(parsed.gstin, '27AABCK4321D1Z9');
  assert.equal(parsed.pan, 'AABCK4321D');
  assert.ok(parsed.emails.includes('founders@kestreldigital.in'));
  assert.ok(parsed.emails.includes('meera@kestreldigital.in'));
  assert.ok(parsed.phones.includes('+91 98201 12233'));
  assert.equal(parsed.directors[0].din, '09123456');
  assert.equal(parsed.directors[1].din, '');
  assert.equal(parsed.people[0].linkedinUrl, '');

  // Failed TinyFish run must return null cleanly
  const failed = parseTinyFishEnrichmentResult(
    { status: 'FAILED', error: 'Navigation timeout' },
    'https://kestreldigital.in',
  );
  assert.equal(failed, null);
});

test('runWithTinyFishSingleInstance strictly enforces max 1 concurrent TinyFish browser instance', async () => {
  let maxConcurrent = 0;
  const order: number[] = [];

  await Promise.all(
    [1, 2, 3, 4].map((id) =>
      runWithTinyFishSingleInstance(async () => {
        maxConcurrent = Math.max(maxConcurrent, getTinyFishActiveCount());
        order.push(id);
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(getTinyFishActiveCount(), 1);
        return id;
      }),
    ),
  );

  assert.equal(maxConcurrent, 1);
  assert.equal(getTinyFishActiveCount(), 0);
  assert.deepEqual(order, [1, 2, 3, 4]);
});

test('normalizeScopeBlueprint sanitizes URLs, filters built-in sources, dedupes rule codes, and clamps defaults', () => {
  const blueprint = normalizeScopeBlueprint({
    prompt: 'Find Indian B2B cloud security SaaS companies',
    modelMeta: {
      usedFallback: false,
      primaryModel: 'gemini-4-hydrogen',
      activeProvider: 'gemini',
      activeModel: 'gemini-4-hydrogen',
      triggerReason: '',
      keyStatusNotice: '',
      transparencySummary: 'System Gemini',
    },
    raw: {
      name: 'India Cloud Security & SOC2 SaaS Vendors',
      description: 'Find Indian B2B cloud security and SOC2 automation SaaS companies selling globally.',
      targetDomain: 'Cloud Security, DevSecOps, SOC2 Compliance SaaS',
      entityLabel: 'SaaS Companies',
      defaultPurposeCode: 'P0802',
      evaluatorPromptContext: 'Prioritize India-headquartered security SaaS vendors with USD pricing.',
      summaryRationale: 'Selected Indian SaaS directories and strict compliance/export gates.',
      maxLeadsPerRun: 900, // should clamp to 500
      dailyEmailTarget: 150,
      targetAudiences: ['Businesses (B2B Companies)', 'Tech / CTO / Engineering Leaders'],
      concurrency: 12, // should clamp to 5
      recommendedBuiltinSources: [
        { sourceId: 'clutch_agencies_in', reason: 'Top Indian tech vendors' },
        { sourceId: 'zaubacorp_mca_in', reason: 'MCA verification' },
        { sourceId: 'nonexistent_fake_source', reason: 'Must be filtered out' },
      ],
      suggestedSourceUrls: [
        {
          name: 'NASSCOM Member Directory',
          endpointUrl: 'https://nasscom.in/members-listing',
          accessPattern: 'SSR_HTML',
          reason: 'Public Indian software company directory',
        },
        {
          name: 'Localhost SSRF Attempt',
          endpointUrl: 'http://localhost:3000/admin',
          accessPattern: 'SSR_HTML',
          reason: 'Blocked',
        },
        {
          name: 'Private IP Attempt',
          endpointUrl: 'http://192.168.1.1/list',
          accessPattern: 'JSON_API',
          reason: 'Blocked',
        },
        {
          name: 'Placeholder Domain',
          endpointUrl: 'https://example.com/directory',
          accessPattern: 'SSR_HTML',
          reason: 'Blocked',
        },
        {
          name: 'Duplicate NASSCOM',
          endpointUrl: 'https://nasscom.in/members-listing/',
          accessPattern: 'SSR_HTML',
          reason: 'Duplicate URL must be skipped',
        },
      ],
      suggestedRules: [
        {
          category: 'ICP',
          code: 'ICP-01',
          name: 'Cloud Security SaaS',
          description: 'B2B security SaaS built in India',
          purposeCode: 'P0802',
          billingModel: 'Annual SaaS Subscription',
          enabled: true,
          reason: 'Core ICP',
        },
        {
          category: 'GATE',
          code: 'G1',
          name: 'India HQ Verified',
          description: 'Registered office or team in India',
          purposeCode: '',
          billingModel: '',
          enabled: true,
          reason: 'Geo gate',
        },
        {
          category: 'GATE',
          code: 'G1', // duplicate code must be auto-disambiguated
          name: 'Global USD Pricing',
          description: 'Sells to international customers',
          purposeCode: '',
          billingModel: '',
          enabled: true,
          reason: 'Export gate',
        },
        {
          category: 'EXCLUSION',
          code: 'E1',
          name: 'Consumer Antivirus Retail',
          description: 'Skip B2C consumer-only antivirus resellers',
          purposeCode: '',
          billingModel: '',
          enabled: true,
          reason: 'Avoid B2C',
        },
      ],
    },
  });

  assert.equal(blueprint.name, 'India Cloud Security & SOC2 SaaS Vendors');
  assert.equal(blueprint.maxLeadsPerRun, 500);
  assert.equal(blueprint.dailyEmailTarget, 150);
  assert.deepEqual(blueprint.targetAudiences, [
    'Businesses (B2B Companies)',
    'Tech / CTO / Engineering Leaders',
  ]);
  assert.equal(blueprint.concurrency, 5);
  assert.deepEqual(
    blueprint.recommendedBuiltinSources.map((s) => s.sourceId),
    ['clutch_agencies_in', 'zaubacorp_mca_in'],
  );
  assert.equal(blueprint.suggestedSourceUrls.length, 1);
  assert.equal(blueprint.suggestedSourceUrls[0].endpointUrl, 'https://nasscom.in/members-listing');

  const ruleCodes = blueprint.suggestedRules.map((r) => r.code);
  assert.equal(new Set(ruleCodes).size, ruleCodes.length);
  assert.ok(ruleCodes.includes('ICP-01'));
  assert.ok(ruleCodes.includes('G1'));
  assert.ok(ruleCodes.includes('E1'));
});

test('generateLeadId preserves legacy default scope IDs and isolates custom scopes per domain', () => {
  const defaultNoScope = generateLeadId('acmeresearch.in');
  const defaultExplicit = generateLeadId('acmeresearch.in', 'scope_jpsl_crossborder');
  const secondScope = generateLeadId('acmeresearch.in', 'scope_research_firm_promo');
  const thirdScope = generateLeadId('acmeresearch.in', 'scope_enterprise_saas');

  assert.equal(defaultNoScope, defaultExplicit);
  assert.notEqual(defaultNoScope, secondScope);
  assert.notEqual(secondScope, thirdScope);
  assert.match(secondScope, /^JPSL-IN-\d{6}-[a-f0-9]{8}$/);
});

test('evaluateScopeQualityDeterministic flags 50+ emails/day readiness accurately and emits autoFixPatch when under-configured', () => {
  const effectiveReport = evaluateScopeQualityDeterministic({
    name: 'Research Firm Enterprise Outreach',
    description:
      'Find mid-market and enterprise FMCG, BFSI, healthcare, and D2C brands across India and global hubs with active strategy and consumer insights teams to promote our research firm.',
    targetDomain: 'FMCG, BFSI, Healthcare, D2C Consumer Brands, Consulting',
    status: 'active',
    evaluatorPromptContext:
      'Qualify active B2B/enterprise brands with marketing, strategy, or insights teams and live corporate contact pages.',
    enabledSources: [],
    customSources: [
      {
        name: 'IBEF India Industry Leaders',
        endpointUrl: 'https://www.ibef.org/industry',
        accessPattern: 'SSR_HTML',
        enabled: true,
      },
      {
        name: 'NASSCOM Member Directory',
        endpointUrl: 'https://nasscom.in/members-listing',
        accessPattern: 'SSR_HTML',
        enabled: true,
      },
    ],
    rules: [
      { category: 'ICP', code: 'ICP-01', name: 'Enterprise Insights Buyers', enabled: true },
      { category: 'GATE', code: 'G1', name: 'Active Operating Company', enabled: true },
      { category: 'GATE', code: 'G2', name: 'Target Vertical Fit', enabled: true },
      { category: 'EXCLUSION', code: 'E1', name: 'Skip Solo Freelancers', enabled: true },
      { category: 'SIGNAL', code: 'S1', name: 'Public Contact / Leadership Page', enabled: true },
    ],
    maxLeadsPerRun: 120,
    concurrency: 5,
    autoEnrichTier1And2: true,
    enableSearchGrounding: true,
  });

  assert.equal(effectiveReport.verdict, 'EFFECTIVE_DAILY');
  assert.equal(effectiveReport.meetsDailyEmailTarget, true);
  assert.ok(effectiveReport.estimatedDailyEmails >= DAILY_EMAIL_TARGET);
  assert.ok(effectiveReport.score >= 85);

  const weakReport = evaluateScopeQualityDeterministic({
    name: 'Second Scope',
    description: 'Leads',
    targetDomain: '',
    status: 'active',
    evaluatorPromptContext: '',
    enabledSources: [],
    customSources: [],
    rules: [],
    maxLeadsPerRun: 50,
    concurrency: 2,
    autoEnrichTier1And2: false,
    enableSearchGrounding: false,
  });

  assert.equal(weakReport.verdict, 'INEFFECTIVE');
  assert.equal(weakReport.meetsDailyEmailTarget, false);
  assert.equal(weakReport.autoFixPatch.autoEnrichTier1And2, true);
  assert.equal(weakReport.autoFixPatch.enableSearchGrounding, true);
  assert.ok((weakReport.autoFixPatch.maxLeadsPerRun || 0) >= 120);
  assert.ok(weakReport.recommendedFixes.length >= 2);
});

test('evaluateScopeQualityDeterministic respects per-scope dailyEmailTarget (not restricted to 50) and multi-select targetAudiences', () => {
  const boutiqueScope = evaluateScopeQualityDeterministic({
    name: 'Boutique Individual & Executive Advisors',
    description:
      'Find independent retail investors, family office principals, and consulting founders across Mumbai and Bengaluru for bespoke market research briefings.',
    targetDomain: 'Wealth Advisory, Family Offices, Independent Consultants',
    targetAudiences: [
      'Individuals (General / B2C)',
      'Founders & C-Suite Executives',
      'Independent Consultants / Freelancers',
    ],
    dailyEmailTarget: 20,
    status: 'active',
    evaluatorPromptContext: 'Qualify active founders and independent advisors with direct email contacts.',
    enabledSources: [],
    customSources: [
      {
        name: 'Verified Advisory Directory',
        endpointUrl: 'https://www.ibef.org/industry',
        accessPattern: 'SSR_HTML',
        enabled: true,
      },
    ],
    rules: [
      { category: 'ICP', code: 'ICP-01', name: 'Individual Advisors', enabled: true },
      { category: 'GATE', code: 'G1', name: 'Active Profile', enabled: true },
      { category: 'EXCLUSION', code: 'E1', name: 'Skip Inactive', enabled: true },
      { category: 'SIGNAL', code: 'S1', name: 'Public Email', enabled: true },
    ],
    maxLeadsPerRun: 60,
    concurrency: 4,
    autoEnrichTier1And2: true,
    enableSearchGrounding: true,
  });

  assert.equal(boutiqueScope.dailyEmailTarget, 20);
  assert.equal(boutiqueScope.meetsDailyEmailTarget, true);
  assert.equal(boutiqueScope.verdict, 'EFFECTIVE_DAILY');

  const highVolumeScope = evaluateScopeQualityDeterministic({
    name: 'High-Volume Pan-India B2B & Individual Research Outreach',
    description:
      'Reach 200 verified corporate strategy teams, universities, and retail D2C brand leaders daily across India for syndicated research reports.',
    targetDomain: 'FMCG, D2C, Universities, Healthcare, Consulting',
    targetAudiences: [
      'Businesses (B2B Companies)',
      'Strategy, Insights & Research Buyers',
      'Academic Institutions / Researchers',
    ],
    dailyEmailTarget: 200,
    status: 'active',
    evaluatorPromptContext: 'High-volume outreach to active organizations with direct emails.',
    enabledSources: ['clutch_agencies_in'],
    customSources: [
      {
        name: 'IBEF Directory',
        endpointUrl: 'https://www.ibef.org/industry',
        accessPattern: 'SSR_HTML',
        enabled: true,
      },
    ],
    rules: [
      { category: 'ICP', code: 'ICP-01', name: 'Research Buyers', enabled: true },
      { category: 'GATE', code: 'G1', name: 'Active Org', enabled: true },
      { category: 'EXCLUSION', code: 'E1', name: 'Skip Spam', enabled: true },
      { category: 'SIGNAL', code: 'S1', name: 'Contact Email', enabled: true },
    ],
    maxLeadsPerRun: 120,
    concurrency: 5,
    autoEnrichTier1And2: true,
    enableSearchGrounding: true,
  });

  assert.equal(highVolumeScope.dailyEmailTarget, 200);
  assert.equal(highVolumeScope.meetsDailyEmailTarget, false);
  assert.ok((highVolumeScope.autoFixPatch.maxLeadsPerRun || 0) > 250);
});

test('filterVerifiedWorkingSourceUrls strictly keeps live HTTP 2xx/3xx working URLs and drops broken/excluded URLs', async () => {
  const candidates = [
    {
      name: 'Working Directory A',
      endpointUrl: 'https://working-a.example.in/directory',
      accessPattern: 'SSR_HTML' as const,
      reason: 'Active member listing',
    },
    {
      name: 'Redirected Working Directory B',
      endpointUrl: 'https://working-b.example.in/old-path',
      accessPattern: 'SSR_HTML' as const,
      reason: 'Redirects cleanly to active directory',
    },
    {
      name: 'Broken 404 Page',
      endpointUrl: 'https://broken-404.example.in/members',
      accessPattern: 'SSR_HTML' as const,
      reason: 'Should be dropped',
    },
    {
      name: 'Cloudflare Blocked 403',
      endpointUrl: 'https://blocked-403.example.in/list',
      accessPattern: 'SSR_HTML' as const,
      reason: 'Should be dropped',
    },
    {
      name: 'Server Error 500',
      endpointUrl: 'https://err-500.example.in/companies',
      accessPattern: 'SSR_HTML' as const,
      reason: 'Should be dropped',
    },
    {
      name: 'Already Excluded URL',
      endpointUrl: 'https://already-added.example.in/list',
      accessPattern: 'SSR_HTML' as const,
      reason: 'Excluded before probing',
    },
  ];

  const { working, droppedCount } = await filterVerifiedWorkingSourceUrls(candidates, {
    maxKeep: 6,
    excludeUrls: ['https://already-added.example.in/list/'],
    probeFn: async (url) => {
      if (url.includes('working-a')) {
        return {
          working: true,
          finalUrl: url,
          httpStatus: 200,
          extractedLinks: 42,
          note: 'Verified working (HTTP 200 · 42 outbound domains)',
        };
      }
      if (url.includes('working-b')) {
        return {
          working: true,
          finalUrl: 'https://working-b.example.in/members',
          httpStatus: 200,
          extractedLinks: 18,
          note: 'Verified working (HTTP 200 · 18 outbound domains)',
        };
      }
      if (url.includes('broken-404')) {
        return { working: false, finalUrl: url, httpStatus: 404, note: 'HTTP 404 (not working)' };
      }
      if (url.includes('blocked-403')) {
        return { working: false, finalUrl: url, httpStatus: 403, note: 'HTTP 403 (not working)' };
      }
      return { working: false, finalUrl: url, httpStatus: 500, note: 'HTTP 500 (not working)' };
    },
  });

  assert.equal(droppedCount, 3);
  assert.equal(working.length, 2);
  assert.equal(working[0].endpointUrl, 'https://working-a.example.in/directory');
  assert.equal(working[0].verifiedHttpStatus, 200);
  assert.equal(working[1].endpointUrl, 'https://working-b.example.in/members');
  assert.equal(working[1].verifiedHttpStatus, 200);
});

test('buildDeterministicScopeImprovement generates targeted fixes for operational settings, unreachable URLs, excess hard gates, and missing audiences', () => {
  const plan = buildDeterministicScopeImprovement(
    {
      name: 'Market Research Enterprise & Consultant Outreach',
      description:
        'Target FMCG marketing leaders and independent consultants across India for syndicated market research briefings.',
      targetDomain: 'FMCG, Market Research, Consulting',
      status: 'paused',
      evaluatorPromptContext: 'Focus on active brands and independent consultants.',
      enabledSources: [],
      customSources: [
        {
          name: 'Broken Directory',
          endpointUrl: 'https://dead-link.example.in/list',
          accessPattern: 'SSR_HTML',
          enabled: true,
        },
        {
          name: 'Working Directory',
          endpointUrl: 'https://www.ibef.org/industry',
          accessPattern: 'SSR_HTML',
          enabled: true,
        },
      ],
      sourceProbes: [
        {
          name: 'Broken Directory',
          url: 'https://dead-link.example.in/list',
          status: 'unreachable',
          httpStatus: 404,
          note: 'Returned HTTP 404',
        },
      ],
      rules: [
        { category: 'GATE', code: 'G1', name: 'Gate 1', enabled: true },
        { category: 'GATE', code: 'G2', name: 'Gate 2', enabled: true },
        { category: 'GATE', code: 'G3', name: 'Gate 3', enabled: true },
        { category: 'GATE', code: 'G4', name: 'Gate 4', enabled: true },
        { category: 'GATE', code: 'G5', name: 'Gate 5', enabled: true },
        { category: 'GATE', code: 'G6', name: 'Gate 6', enabled: true },
        { category: 'GATE', code: 'G7', name: 'Gate 7', enabled: true },
        { category: 'GATE', code: 'G8', name: 'Gate 8', enabled: true },
      ],
      maxLeadsPerRun: 40,
      concurrency: 2,
      autoEnrichTier1And2: false,
      enableSearchGrounding: false,
      dailyEmailTarget: 80,
      targetAudiences: [],
    },
    [
      'Set Scope Status to Active (currently "paused") to run daily lead discovery.',
      'Enable "Search Grounding" to uncover net-new daily target leads.',
      'Enable "Auto-Enrich Qualified Leads" so contact emails are collected.',
      'Increase Leads / Run from 40 to at least 180.',
      'Remove or replace 1 non-working source URL (Broken Directory).',
      'You have 8 active hard gates — keep 3–5 core gates and move secondary criteria into Signals.',
      'Select at least one Target Audience category so discovery prioritizes the right profiles.',
    ],
  );

  assert.equal(plan.scopeFieldUpdates.status, 'active');
  assert.equal(plan.scopeFieldUpdates.enableSearchGrounding, true);
  assert.equal(plan.scopeFieldUpdates.autoEnrichTier1And2, true);
  assert.ok((plan.scopeFieldUpdates.targetAudiences || []).length >= 1);
  assert.equal(plan.customSourceUrlsToRemove.length, 1);
  assert.equal(plan.customSourceUrlsToRemove[0].endpointUrl, 'https://dead-link.example.in/list');
  assert.equal(plan.rulesToUpdate.length, 3);
  assert.deepEqual(
    plan.rulesToUpdate.map((r) => [r.code, r.newCategory]),
    [
      ['G6', 'SIGNAL'],
      ['G7', 'SIGNAL'],
      ['G8', 'SIGNAL'],
    ],
  );
});

test('isCrossBorderFxScope restricts Cross-Border FX ROI math strictly to cross-border FX scopes', () => {
  assert.equal(
    isCrossBorderFxScope({ scopeId: 'scope_jpsl_crossborder', name: 'JPSL Cross-Border' }),
    true,
  );
  assert.equal(
    isCrossBorderFxScope({
      scopeId: 'scope_custom_fx',
      templateKey: 'jpsl_crossborder',
      name: 'Export Payments',
    }),
    true,
  );
  assert.equal(
    isCrossBorderFxScope({
      scopeId: 'scope_fx_remittance',
      name: 'Cross-Border FX Remittance Exporters',
      description: 'Find agencies saving on international wire and forex markup.',
    }),
    true,
  );

  // Non-cross-border scopes must NEVER enable Cross-Border FX ROI math
  assert.equal(
    isCrossBorderFxScope({
      scopeId: 'scope_research_firm',
      templateKey: 'custom_blank',
      name: 'Research Firm Outreach',
      description: 'Promote our market research firm to FMCG and healthcare leaders.',
      targetDomain: 'Market Research, Consumer Insights',
    }),
    false,
  );
  assert.equal(
    isCrossBorderFxScope({
      scopeId: 'scope_doctors',
      templateKey: 'custom_blank',
      name: 'Cardiologists & Clinicians Outreach',
      description: 'Identify practicing doctors and cardiologists in India.',
      targetAudiences: ['Doctors & Clinicians'],
    }),
    false,
  );
  assert.equal(isCrossBorderFxScope(null), false);

  // Value math zeroed out for non-FX scopes and preserved for FX scopes
  const nonFxMath = computeScopeValueMath({
    isCrossBorderFx: false,
    estimatedHeadcount: 40,
    estimatedTicketUsd: 6000,
    icpSegment: 'ICP-01',
  });
  assert.equal(nonFxMath.annualSavingsUsd, 0);
  assert.equal(nonFxMath.annualSavingsInr, 0);
  assert.equal(nonFxMath.monthlyVolumeUsd, 0);
  assert.equal(nonFxMath.purposeCode, '');

  const fxMath = computeScopeValueMath({
    isCrossBorderFx: true,
    estimatedHeadcount: 21,
    estimatedTicketUsd: 5000,
    icpSegment: 'ICP-04a',
  });
  assert.ok(fxMath.annualSavingsUsd > 0);
  assert.equal(fxMath.purposeCode, 'P1007');
});

test('detectScopeTargetingMode identifies person-only scopes and extracts exact allowed person categories', () => {
  const doctorScope = detectScopeTargetingMode({
    scopeId: 'scope_doctors',
    name: 'India Cardiologists & Physicians',
    description: 'Identify practicing doctors and cardiologists across metro cities.',
    targetAudiences: ['Doctors & Clinicians'],
    entityLabel: 'Doctor',
  });
  assert.equal(doctorScope.mode, 'person');
  assert.equal(doctorScope.isPersonOnly, true);
  assert.equal(doctorScope.isPersonTargeted, true);
  assert.deepEqual(doctorScope.personCategories, ['Doctors & Clinicians']);
  assert.equal(doctorScope.entityPlural, 'People');

  const consultantScope = detectScopeTargetingMode({
    scopeId: 'scope_consultants',
    name: 'Independent Consultants & General Individuals',
    targetAudiences: ['Independent Professionals & Consultants', 'Individuals (General / B2C)'],
  });
  assert.equal(consultantScope.mode, 'person');
  assert.equal(consultantScope.isPersonOnly, true);
  assert.equal(consultantScope.personCategories.length, 2);

  const b2bScope = detectScopeTargetingMode({
    scopeId: 'scope_b2b',
    name: 'B2B SaaS Companies',
    targetAudiences: ['Businesses (B2B Companies)', 'Startups & Scaleups'],
    entityLabel: 'Company',
  });
  assert.equal(b2bScope.mode, 'organization');
  assert.equal(b2bScope.isPersonOnly, false);
  assert.equal(b2bScope.isPersonTargeted, false);

  const defaultFxScope = detectScopeTargetingMode({
    scopeId: 'scope_jpsl_crossborder',
    templateKey: 'jpsl_crossborder',
  });
  assert.equal(defaultFxScope.mode, 'organization');
  assert.equal(defaultFxScope.isPersonOnly, false);
});

test('Person-only scopes reject bare institution names and off-category people while keeping matching individuals', () => {
  // Bare institutions must be rejected
  assert.equal(looksLikeBareInstitutionName('AIIMS Delhi'), true);
  assert.equal(looksLikeBareInstitutionName('IIT Bombay'), true);
  assert.equal(looksLikeBareInstitutionName('Apollo Hospitals'), true);
  assert.equal(looksLikeBareInstitutionName('Acme Technologies Pvt Ltd'), true);
  assert.equal(looksLikeBareInstitutionName('National Research Institute'), true);
  assert.equal(looksLikeBareInstitutionName('Kantar'), true);

  // Real named people (with or without role suffix) must be accepted
  assert.equal(looksLikeBareInstitutionName('Dr. Priya Nair — Cardiologist'), false);
  assert.equal(looksLikeBareInstitutionName('Rohan Mehta - Independent Consultant'), false);
  assert.equal(looksLikeBareInstitutionName('Prof. Ananya Deshmukh'), false);
  assert.equal(looksLikeBareInstitutionName('Vikramaditya Rao'), false);

  const doctorScopeCtx = {
    scopeId: 'scope_doctors',
    scopeName: 'Cardiologist Outreach',
    targetAudiences: ['Doctors & Clinicians'],
    entityLabel: 'Doctor',
  };

  const baseCandidate = {
    leadId: 'JPSL-IN-000001-abcdef12',
    domain: 'heartcare.in',
    websiteUrl: 'https://heartcare.in',
    city: 'Mumbai',
    country: 'India',
    sourceId: 'custom_1',
    sourceName: 'Medical Directory',
    sourceCategory: 'Custom',
    sourceUrl: 'https://heartcare.in',
    rawCardPayload: '{}',
  };

  // Reject bare hospital/institution
  assert.equal(
    filterCandidateForScope({ ...baseCandidate, companyName: 'Apollo Hospitals' }, doctorScopeCtx),
    false,
  );
  // Reject off-category individual (e.g. a Fashion Influencer when scope asks for Doctors & Clinicians)
  assert.equal(
    filterCandidateForScope(
      { ...baseCandidate, companyName: 'Kabir Malhotra — Fashion Influencer' },
      doctorScopeCtx,
    ),
    false,
  );
  // Accept matching doctor category
  assert.equal(
    filterCandidateForScope(
      { ...baseCandidate, companyName: 'Dr. Priya Nair — Cardiologist' },
      doctorScopeCtx,
    ),
    true,
  );

  // Dedupe key + lead ID allow two distinct people sharing an institutional domain
  const keyA = buildCandidateDedupeKey(
    { domain: 'heartcare.in', companyName: 'Dr. Priya Nair — Cardiologist' },
    true,
  );
  const keyB = buildCandidateDedupeKey(
    { domain: 'heartcare.in', companyName: 'Dr. Arjun Verma — Interventional Cardiologist' },
    true,
  );
  assert.notEqual(keyA, keyB);

  const idA = generateLeadId('heartcare.in', 'scope_doctors', 'Dr. Priya Nair');
  const idB = generateLeadId('heartcare.in', 'scope_doctors', 'Dr. Arjun Verma');
  const idOrg = generateLeadId('heartcare.in', 'scope_doctors');
  assert.notEqual(idA, idB);
  assert.notEqual(idA, idOrg);

  // Deterministic pre-screen immediately disqualifies bare institution on person-only scope
  const preScreenInstitution = preScreenLeadDeterministic({
    domain: 'apollohospitals.com',
    companyName: 'Apollo Hospitals',
    pages: [
      {
        url: 'https://apollohospitals.com/',
        subpath: '/',
        httpStatus: 200,
        sha256Hash: 'abc',
        pageTitle: 'Apollo Hospitals India',
        extractedTextClean: 'Leading multi-specialty hospital chain in India.',
        emails: ['info@apollohospitals.com'],
        phones: [],
        currencies: ['INR'],
        techStack: [],
        legalMentions: [],
      },
    ],
    scopeId: 'scope_doctors',
    targetAudiences: ['Doctors & Clinicians'],
    entityLabel: 'Doctor',
  });
  assert.equal(preScreenInstitution?.qualificationTier, 'TIER_4_FAIL');
  assert.equal(preScreenInstitution?.isQualified, false);
  assert.deepEqual(preScreenInstitution?.triggeredExclusions, ['INSTITUTION_NOT_PERSON']);
});

test('resolveTargetRoleForScope and normalizeScopeBlueprint respect person-only categories and non-FX defaults', () => {
  // Corporate executive filter would drop Cardiologist / Independent Consultant, but scope-aware resolver keeps them
  assert.equal(filterTargetRole('Senior Cardiologist'), null);
  assert.equal(
    resolveTargetRoleForScope({
      rawTitle: 'Senior Cardiologist',
      isPersonOnly: true,
      personCategories: ['Doctors & Clinicians'],
    }),
    'Senior Cardiologist',
  );
  assert.equal(
    resolveTargetRoleForScope({
      rawTitle: 'Independent Management Consultant',
      isPersonOnly: true,
      personCategories: ['Independent Professionals & Consultants'],
    }),
    'Independent Management Consultant',
  );
  // Off-category person role is still rejected on strict person-only scope
  assert.equal(
    resolveTargetRoleForScope({
      rawTitle: 'Wedding Photographer',
      isPersonOnly: true,
      personCategories: ['Doctors & Clinicians'],
    }),
    null,
  );
  assert.equal(
    matchPersonRoleToCategories('Market Research Analyst', ['Strategy, Insights & Research Buyers'], true),
    'Market Research Analyst',
  );

  // Person-only scope blueprint must not attach B2B agency built-ins or P0802 FX purpose code
  const personBlueprint = normalizeScopeBlueprint({
    prompt: 'Find practicing cardiologists and independent clinical researchers in India',
    modelMeta: {
      usedFallback: false,
      primaryModel: 'gemini-4-hydrogen',
      activeProvider: 'gemini',
      activeModel: 'gemini-4-hydrogen',
      triggerReason: '',
      keyStatusNotice: '',
      transparencySummary: 'System Gemini',
    },
    raw: {
      name: 'India Cardiologists & Clinical Researchers',
      description: 'Identify practicing cardiologists and independent clinical researchers across India.',
      targetDomain: 'Cardiology, Clinical Research',
      entityLabel: 'Organization', // should be overridden to person label
      defaultPurposeCode: 'P0802', // should be cleared for non-FX scope
      targetAudiences: ['Doctors & Clinicians', 'Researchers & Scientists'],
      recommendedBuiltinSources: [
        { sourceId: 'clutch_agencies_in', reason: 'Wrong B2B agency source' },
        { sourceId: 'zaubacorp_mca_in', reason: 'Wrong corporate registry' },
      ],
      suggestedSourceUrls: [],
      suggestedRules: [],
    },
  });

  assert.equal(personBlueprint.defaultPurposeCode, '');
  assert.deepEqual(personBlueprint.recommendedBuiltinSources, []);
  assert.notEqual(personBlueprint.entityLabel.toLowerCase(), 'organization');
});

test('Public forum scraping labels all 8 registries/forums, parses Reddit JSON, and extracts personal LinkedIn /in/ IDs of actual people', () => {
  // All 8 requested public registries & forums + personal LinkedIn profile classification
  assert.equal(classifyForumSourceLabel('https://www.zaubacorp.com/company/ACME/U123'), 'ZaubaCorp (MCA)');
  assert.equal(classifyForumSourceLabel('https://www.tofler.in/acme/company/U123'), 'Tofler Financials');
  assert.equal(classifyForumSourceLabel('https://www.indiamart.com/acme/'), 'IndiaMART B2B');
  assert.equal(classifyForumSourceLabel('https://www.justdial.com/Mumbai/Acme'), 'Justdial Directory');
  assert.equal(classifyForumSourceLabel('https://clutch.co/profile/acme'), 'Clutch.co');
  assert.equal(classifyForumSourceLabel('https://www.ambitionbox.com/overview/acme'), 'AmbitionBox');
  assert.equal(classifyForumSourceLabel('https://www.reddit.com/r/indianstartups/comments/abc'), 'Reddit Public Forum');
  assert.equal(classifyForumSourceLabel('https://github.com/acme-india'), 'GitHub Public');
  assert.equal(
    classifyForumSourceLabel('https://in.linkedin.com/in/rohan-kulkarni-acme'),
    'LinkedIn People Profile',
  );

  // Personal LinkedIn URL normalization & handle extraction
  assert.equal(
    normalizeLinkedInUrl('https://in.linkedin.com/in/rohan-kulkarni-acme/?trk=public_profile'),
    'https://www.linkedin.com/in/rohan-kulkarni-acme',
  );
  assert.equal(isPersonalLinkedInUrl('https://in.linkedin.com/in/rohan-kulkarni-acme'), true);
  assert.equal(isPersonalLinkedInUrl('https://www.linkedin.com/company/acme-digital'), false);
  assert.equal(extractLinkedInHandle('https://in.linkedin.com/in/rohan-kulkarni-acme'), 'rohan-kulkarni-acme');
  assert.equal(extractLinkedInHandle('https://www.linkedin.com/company/acme-digital'), '');
  assert.equal(normalizeLinkedInUrl('https://www.linkedin.com/in/authwall'), '');

  // Parse actual person from LinkedIn search snippet
  const parsedPerson = parseLinkedInPersonFromSnippet({
    title: 'Rohan Kulkarni - Co-Founder & CEO - Acme Digital | LinkedIn',
    snippet: 'Co-Founder & CEO at Acme Digital · Bengaluru · Reach me at rohan@acmedigital.in or +91 98450 11223',
    url: 'https://in.linkedin.com/in/rohan-kulkarni-acme?originalSubdomain=in',
  });
  assert.ok(parsedPerson);
  assert.equal(parsedPerson.fullName, 'Rohan Kulkarni');
  assert.equal(parsedPerson.linkedinHandle, 'rohan-kulkarni-acme');
  assert.equal(parsedPerson.linkedinUrl, 'https://www.linkedin.com/in/rohan-kulkarni-acme');
  assert.equal(parsedPerson.email, 'rohan@acmedigital.in');
  assert.equal(parsedPerson.phone, '+91 98450 11223');

  // Company page must NOT be parsed as a personal LinkedIn profile
  assert.equal(
    parseLinkedInPersonFromSnippet({
      title: 'Acme Digital Pvt Ltd | LinkedIn',
      snippet: 'Digital transformation agency in India.',
      url: 'https://www.linkedin.com/company/acme-digital',
    }),
    null,
  );

  // Name-aware personal LinkedIn matcher matches each person to THEIR OWN handle (never another person's)
  const pool = [
    'https://www.linkedin.com/in/priya-menon-cfo',
    'https://www.linkedin.com/in/rohan-kulkarni-acme',
  ];
  assert.equal(
    matchPersonalLinkedInUrlForName('Rohan Kulkarni', pool),
    'https://www.linkedin.com/in/rohan-kulkarni-acme',
  );
  assert.equal(
    matchPersonalLinkedInUrlForName('Priya Menon', pool),
    'https://www.linkedin.com/in/priya-menon-cfo',
  );
  assert.equal(matchPersonalLinkedInUrlForName('Vikramaditya Rao', pool), '');

  // ensureMinimumQualifiedContacts assigns each person their own matched LinkedIn ID (not blind index)
  const matchedContacts = ensureMinimumQualifiedContacts({
    companyName: 'Acme Digital',
    domain: 'acmedigital.in',
    mxValid: true,
    existingContacts: [
      {
        fullName: 'Rohan Kulkarni',
        rawTitle: 'Co-Founder & CEO',
        normalizedRole: 'Founder / Co-Founder',
        din: '',
        email: 'rohan@acmedigital.in',
        emailConfidence: 'verified',
        mxValid: true,
        phone: '',
        linkedinUrl: '',
        sourceNote: 'MCA Director',
      },
      {
        fullName: 'Vikramaditya Rao',
        rawTitle: 'CFO',
        normalizedRole: 'CFO',
        din: '',
        email: 'vikram@acmedigital.in',
        emailConfidence: 'verified',
        mxValid: true,
        phone: '',
        linkedinUrl: '',
        sourceNote: 'MCA Director',
      },
    ],
    companyEmails: ['hello@acmedigital.in'],
    companyPhones: ['+91 98450 11223'],
    linkedinCompanyUrl: 'https://www.linkedin.com/company/acme-digital',
    linkedinProfileUrls: pool,
  });
  // Rohan gets his exact /in/rohan-kulkarni-acme even though Priya was at index 0
  assert.equal(matchedContacts[0].linkedinUrl, 'https://www.linkedin.com/in/rohan-kulkarni-acme');
  assert.ok(matchedContacts[0].sourceNote.includes('in/rohan-kulkarni-acme'));
  // Vikram does NOT wrongly steal Priya's personal profile; falls back cleanly to company LinkedIn page
  assert.equal(matchedContacts[1].linkedinUrl, 'https://www.linkedin.com/company/acme-digital');

  // Reddit JSON search parser extracts emails, phones, and turnover clues
  const redditSnippets = parseRedditSearchJson({
    data: {
      children: [
        {
          data: {
            subreddit_name_prefixed: 'r/indianstartups',
            title: 'Working with Acme Digital — feedback',
            selftext: 'Their annual turnover crossed INR 15 Cr. Contact founders@acmedigital.in or +91 98201 33445.',
            permalink: '/r/indianstartups/comments/xyz123/acme_digital/',
          },
        },
      ],
    },
  });
  assert.equal(redditSnippets.length, 1);
  assert.equal(redditSnippets[0].forumName, 'Reddit Public Forum');
  assert.ok(extractEmails(redditSnippets[0].snippet).includes('founders@acmedigital.in'));
  assert.ok(extractPhones(redditSnippets[0].snippet).includes('+91 98201 33445'));
  assert.ok(extractTurnoverMentions(redditSnippets[0].snippet).length >= 1);
});

test('apiFetchJson automatically recovers from transient HTTP 200 HTML proxy warmup responses and reports title on persistent HTML', async () => {
  const originalFetch = globalThis.fetch;
  let crawlCalls = 0;
  let healthCalls = 0;

  try {
    // Scenario 1: First call returns HTTP 200 HTML warmup page, /api/health confirms ready, retry returns JSON
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === '/api/health') {
        healthCalls += 1;
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      crawlCalls += 1;
      if (crawlCalls === 1) {
        return new Response('<!doctype html><html><head><title>Starting App</title></head><body>Warming up</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      return new Response(JSON.stringify({ domain: 'acme.in', pages: [], mxValid: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const recovered = await apiFetchJson<{ domain: string; mxValid: boolean }>('/api/pipeline/crawl', {
      method: 'POST',
      body: { domain: 'acme.in' },
      retryBaseDelayMs: 10,
    });
    assert.equal(recovered.domain, 'acme.in');
    assert.equal(recovered.mxValid, true);
    assert.equal(crawlCalls, 2);
    assert.equal(healthCalls, 1);

    // Scenario 2: Persistent HTML returns descriptive HtmlResponseError including page title
    globalThis.fetch = (async () =>
      new Response('<!doctype html><html><head><title>Server Warmup</title></head><body>Loading...</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })) as typeof fetch;

    await assert.rejects(
      () =>
        apiFetchJson('/api/pipeline/crawl', {
          method: 'POST',
          body: { domain: 'acme.in' },
          retryBaseDelayMs: 5,
        }),
      (err: unknown) => {
        assert.ok(err instanceof HtmlResponseError);
        assert.equal(err.status, 200);
        assert.equal(err.htmlTitle, 'Server Warmup');
        assert.match(err.message, /received HTML instead of JSON \(HTTP 200 — page "Server Warmup"\)/);
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('readResponseTextBounded enforces byte caps on oversized HTML payloads', async () => {
  const largePayload = 'A'.repeat(50_000);
  const res = new Response(largePayload, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
  const capped = await readResponseTextBounded(res, 1024, 3000);
  assert.equal(capped.length, 1024);
});

test('resolveSafeWorkspacePath confines code inspection and editing strictly to safe src/ and server/ files', () => {
  const validExisting = resolveSafeWorkspacePath('src/components/HomeView.tsx', { allowCreate: false });
  assert.equal(validExisting.ok, true);

  const validNew = resolveSafeWorkspacePath('src/components/DemoHelper.tsx', { allowCreate: true });
  assert.equal(validNew.ok, true);

  // Block path traversal, hidden files, config/rules, and core auth modules
  for (const blocked of [
    '../package.json',
    'src/../../.env',
    '.env',
    'firestore.rules',
    'firebase-applet-config.json',
    'server/workspaceAccess.ts',
    'src/lib/firebase.ts',
    'src/components/hack.sh',
  ]) {
    const res = resolveSafeWorkspacePath(blocked, { allowCreate: true });
    assert.equal(res.ok, false, `Expected ${blocked} to be blocked`);
  }
});

test('normalizeAssistantResponse enforces Super Admin and Business User permissions strictly (2 personas)', () => {
  const baseScope = {
    scopeId: 'scope_research',
    name: 'Research Firm Outreach',
    description: 'Find researchers',
    targetDomain: 'Research',
    entityLabel: 'Researcher',
    status: 'active' as const,
    aiMode: 'lite_hybrid' as const,
    maxLeadsPerRun: 100,
    concurrency: 5,
    autoEnrichTier1And2: true,
    enableSearchGrounding: true,
    dailyEmailTarget: 50,
    targetAudiences: ['Individuals'],
    enabledSources: ['google_partners'],
    evaluatorPromptContext: '',
  };

  const candidateActions = {
    reply: 'Proposed actions',
    actions: [
      { type: 'navigate', label: 'Leads', summary: 'Open leads', payload: { tab: 'leads' } },
      { type: 'navigate', label: 'Admin', summary: 'Open admin', payload: { tab: 'admin-access' } },
      { type: 'inspect_code_file', label: 'Read Home', summary: 'Inspect HomeView', payload: { filePath: 'src/components/HomeView.tsx' } },
      {
        type: 'edit_code_file',
        label: 'Edit Home',
        summary: 'Update HomeView',
        payload: { filePath: 'src/components/HomeView.tsx', findText: 'old', replaceText: 'new' },
      },
      {
        type: 'edit_code_file',
        label: 'Blocked Security File',
        summary: 'Attempt tampering',
        payload: { filePath: 'server/workspaceAccess.ts', findText: 'a', replaceText: 'b' },
      },
      {
        type: 'grant_scope_access',
        label: 'Grant Full Access',
        summary: 'Create business operator user',
        payload: {
          email: 'dev@acme.com',
          userType: 'business',
          role: 'operator',
          allScopes: true, // Must be forced to false for non-super-admin!
          scopeIds: ['scope_research'],
        },
      },
    ],
  };

  // 1. Business User (Read-Only Access) -> ONLY navigate to live tab allowed; zero code or admin actions
  const businessRes = normalizeAssistantResponse(candidateActions, {
    activeTab: 'home',
    permissions: {
      email: 'biz@acme.com',
      roleLabel: 'Business View · Read-Only Access',
      userType: 'business',
      isSuperAdmin: false,
      isGlobalAdmin: false,
      canEditCode: false,
      canAdminActiveScope: false,
      canView: true,
      canRun: false,
      canDownload: false,
      allScopes: false,
      allowedScopeIds: ['scope_research'],
    },
    activeScope: baseScope,
    availableScopes: [{ scopeId: 'scope_research', name: 'Research Firm Outreach', targetDomain: 'Research', status: 'active', canAdmin: false }],
    activeRules: [],
    customSources: [],
    builtInSourceIds: ['google_partners'],
    metrics: { totalLeads: 10, qualifiedLeads: 5, enrichedLeads: 2, pendingEnrichLeads: 3, excludedLeads: 1, totalContacts: 8, activeMcpConnectors: 0, recentRunsCount: 1 },
  });
  assert.deepEqual(
    businessRes.actions.map((a) => a.type),
    ['navigate'],
  );

  // 2. Super Admin -> Allowed nav (including admin-access), safe code inspect/edit, AND grant_scope_access (enforcing allScopes=false for business user)
  const superRes = normalizeAssistantResponse(candidateActions, {
    activeTab: 'home',
    permissions: {
      email: 'adashutosh@gmail.com',
      roleLabel: 'Super Admin View',
      userType: 'super_admin',
      isSuperAdmin: true,
      isGlobalAdmin: true,
      canEditCode: true,
      canAdminActiveScope: true,
      canView: true,
      canRun: true,
      canDownload: true,
      allScopes: true,
      allowedScopeIds: [],
    },
    activeScope: baseScope,
    availableScopes: [{ scopeId: 'scope_research', name: 'Research Firm Outreach', targetDomain: 'Research', status: 'active', canAdmin: true }],
    activeRules: [],
    customSources: [],
    builtInSourceIds: ['google_partners'],
    metrics: { totalLeads: 10, qualifiedLeads: 5, enrichedLeads: 2, pendingEnrichLeads: 3, excludedLeads: 1, totalContacts: 8, activeMcpConnectors: 0, recentRunsCount: 1 },
  });
  assert.deepEqual(
    superRes.actions.map((a) => a.type),
    ['navigate', 'navigate', 'inspect_code_file', 'edit_code_file', 'grant_scope_access'],
  );
  const grantAction = superRes.actions.find((a) => a.type === 'grant_scope_access');
  assert.equal(grantAction?.requiresConfirmation, true);
  assert.equal(grantAction?.payload.userType, 'business');
  assert.equal(grantAction?.payload.allScopes, false);
  assert.deepEqual(grantAction?.payload.allowedScopeIds, ['scope_research']);
  assert.deepEqual(grantAction?.payload.allowedUserTypes, ['business']);
});

test('applyServerPersonaStepDown strictly enforces 2-persona switching and blocks privilege escalation', () => {
  const superAdminCaller: VerifiedWorkspaceCaller = {
    authenticated: true,
    email: 'adashutosh@gmail.com',
    uid: 'uid_super',
    userType: 'super_admin',
    baseUserType: 'super_admin',
    availableUserTypes: ['super_admin', 'business'],
    isSuperAdmin: true,
    canEditCode: true,
    role: 'admin',
    allScopes: true,
    allowedScopeIds: [],
  };

  // Super Admin switching to Business View drops BOTH Super Admin and code edit rights
  const asBusiness = applyServerPersonaStepDown(superAdminCaller, 'business');
  assert.equal(asBusiness.userType, 'business');
  assert.equal(asBusiness.isSuperAdmin, false);
  assert.equal(asBusiness.canEditCode, false);

  // Legacy 'tech' request normalizes safely to Business View without code edit rights
  const asLegacyTech = applyServerPersonaStepDown(superAdminCaller, 'tech');
  assert.equal(asLegacyTech.userType, 'business');
  assert.equal(asLegacyTech.isSuperAdmin, false);
  assert.equal(asLegacyTech.canEditCode, false);

  // Super Admin switching back to Super Admin keeps full rights
  const asSuper = applyServerPersonaStepDown(superAdminCaller, 'super_admin');
  assert.equal(asSuper.userType, 'super_admin');
  assert.equal(asSuper.isSuperAdmin, true);
  assert.equal(asSuper.canEditCode, true);

  // Business-only user can NEVER escalate to Super Admin
  const businessOnlyCaller: VerifiedWorkspaceCaller = {
    authenticated: true,
    email: 'biz@acme.com',
    uid: 'uid_biz',
    userType: 'business',
    baseUserType: 'business',
    availableUserTypes: ['business'],
    isSuperAdmin: false,
    canEditCode: false,
    role: 'viewer',
    allScopes: false,
    allowedScopeIds: ['scope_research'],
  };
  const bizToSuper = applyServerPersonaStepDown(businessOnlyCaller, 'super_admin');
  assert.equal(bizToSuper.userType, 'business');
  assert.equal(bizToSuper.canEditCode, false);
  assert.equal(bizToSuper.isSuperAdmin, false);
});

test('Product Feature Document generator builds a valid non-empty Microsoft Word (.docx) package', async () => {
  const buf = await buildProductFeatureDocBuffer({
    generatedDate: '2026-12-13',
    workspaceName: 'Jio Vantage',
  });
  assert.ok(Buffer.isBuffer(buf));
  assert.ok(buf.length > 5000, `Expected .docx buffer > 5000 bytes, got ${buf.length}`);
  // OOXML .docx files are standard ZIP archives starting with PK\x03\x04
  assert.equal(buf[0], 0x50);
  assert.equal(buf[1], 0x4b);
  assert.equal(buf[2], 0x03);
  assert.equal(buf[3], 0x04);
});

test('Stage 2 lead upload parser handles CSV, headerless lines, corporate email fallback, dedupe, and exact LeadId parity', () => {
  const sampleParsed = parseUploadedLeadsText(SAMPLE_LEAD_UPLOAD_CSV, {
    scopeId: 'scope_jpsl_crossborder',
  });
  assert.equal(sampleParsed.candidates.length, 3);
  assert.equal(sampleParsed.usedHeaderRow, true);
  assert.equal(sampleParsed.candidates[0].domain, 'acmecloud.in');
  assert.equal(sampleParsed.candidates[0].email, 'founders@acmecloud.in');
  assert.equal(sampleParsed.candidates[0].phone, '+91 98450 11223');
  assert.equal(sampleParsed.candidates[0].contactName, 'Rohan Mehta');

  // Verify exact deterministic SHA-256 leadId parity with server/domain.ts generateLeadId
  assert.equal(
    generateUploadLeadId('acmecloud.in', 'scope_jpsl_crossborder'),
    generateLeadId('acmecloud.in', 'scope_jpsl_crossborder'),
  );
  assert.equal(
    generateUploadLeadId('acmecloud.in', 'scope_custom_research'),
    generateLeadId('acmecloud.in', 'scope_custom_research'),
  );
  assert.notEqual(
    generateUploadLeadId('acmecloud.in', 'scope_jpsl_crossborder'),
    generateUploadLeadId('acmecloud.in', 'scope_custom_research'),
  );

  // Mixed CSV with quoted commas, corporate email domain fallback, free webmail skip, and dedupe
  const mixedCsv = [
    'Company,Website,City,Email,Phone',
    '"Alpha, Beta Pvt Ltd",https://www.alphabeta.co.in/about,Bengaluru,ceo@alphabeta.co.in,+91 98450 00001',
    'Corporate Email Only,,Mumbai,founder@kestrelworks.in,+91 98201 00002',
    'Free Webmail Only,,Delhi,someone@gmail.com,+91 98111 00003',
    'Duplicate Alpha,alphabeta.co.in,Bengaluru,dup@alphabeta.co.in,',
  ].join('\n');

  const mixedParsed = parseUploadedLeadsText(mixedCsv, { scopeId: 'scope_custom_b2b' });
  assert.equal(mixedParsed.candidates.length, 2);
  assert.equal(mixedParsed.skippedRows, 1);
  assert.equal(mixedParsed.duplicateRows, 1);
  assert.equal(mixedParsed.candidates[0].companyName, 'Alpha, Beta Pvt Ltd');
  assert.equal(mixedParsed.candidates[0].domain, 'alphabeta.co.in');
  assert.equal(mixedParsed.candidates[1].domain, 'kestrelworks.in');
  assert.equal(mixedParsed.candidates[1].email, 'founder@kestrelworks.in');

  // Headerless pipe-delimited & bare domain input
  const headerless = parseUploadedLeadsText(
    'Orion Studio | https://orionstudio.in | Pune | hello@orionstudio.in\nzenithcloud.io',
    { scopeId: 'scope_custom_b2b' },
  );
  assert.equal(headerless.usedHeaderRow, false);
  assert.equal(headerless.candidates.length, 2);
  assert.equal(headerless.candidates[0].domain, 'orionstudio.in');
  assert.equal(headerless.candidates[0].email, 'hello@orionstudio.in');
  assert.equal(headerless.candidates[1].domain, 'zenithcloud.io');
});

test('MCP cross-scope applicability matcher resolves applicable scopes, Stage 2 vs Stage 4 connectors, and tool fallbacks', () => {
  const b2bFxScope = {
    scopeId: 'scope_jpsl_crossborder',
    ownerId: 'u1',
    name: 'JPSL Cross-Border B2B Agencies',
    description: 'Indian B2B digital agencies and SaaS exporters billing overseas USD/EUR clients.',
    targetDomain: 'Cross-Border FX, Digital Agencies, Export SaaS, India MCA',
    entityLabel: 'Agencies',
    targetAudiences: ['Businesses (B2B Companies)', 'Founders & C-Suite Executives'],
    dailyEmailTarget: 50,
    templateKey: 'jpsl_crossborder' as const,
    status: 'active' as const,
    defaultPurposeCode: 'P1007',
    evaluatorPromptContext: 'India B2B export agencies',
    enabledSources: [],
    maxLeadsPerRun: 50,
    concurrency: 5,
    aiMode: 'lite_hybrid' as const,
    autoEnrichTier1And2: true,
    enableSearchGrounding: true,
  };

  const individualScope = {
    ...b2bFxScope,
    scopeId: 'scope_person_learners',
    name: 'Individual Retail Learners & Students',
    description: 'Find individual students and solo personal learners looking for mentoring.',
    targetDomain: 'Personal Coaching, Student Mentorship',
    entityLabel: 'Individuals',
    targetAudiences: ['Individuals (General / B2C)', 'Students / Graduates'],
    templateKey: 'custom' as const,
    defaultPurposeCode: '',
    evaluatorPromptContext: 'Individual student mentorship and personal learning support.',
  };

  const apolloUniversal = {
    connectorId: 'mcp_apollo',
    ownerId: 'u1',
    scopeId: 'ALL',
    catalogId: 'apollo_enrichment',
    name: 'Apollo.io Lead Enrichment',
    provider: 'Apollo.io',
    category: 'Lead & Contact Enrichment',
    docsUrl: 'https://docs.apollo.io',
    perspective: 'lead_enrichment' as const,
    lifecycleStages: ['ENRICHING' as const],
    growthOutcomes: ['Verified emails & LinkedIn'],
    description: 'Enrich company & decision-maker emails and LinkedIn.',
    endpointUrl: 'https://mcp.apollo.io/sse',
    transport: 'streamable_http' as const,
    authType: 'bearer' as const,
    authHeaderName: 'Authorization',
    hasAuthToken: true,
    defaultToolName: 'enrich_organization',
    discoveredToolsJson: '[]',
    enabled: true,
    autoRunOnEnrich: true,
    lastTestStatus: 'connected' as const,
    lastTestMessage: 'OK',
    lastTestedAt: '2026-12-14T00:00:00.000Z',
  };

  const firecrawlWebResearch = {
    ...apolloUniversal,
    connectorId: 'mcp_firecrawl',
    scopeId: 'scope_jpsl_crossborder', // legacy single-scope connector should still match other applicable scopes
    catalogId: 'firecrawl_web',
    name: 'Firecrawl Deep Web Scraper',
    provider: 'Firecrawl',
    category: 'Web Research',
    lifecycleStages: ['NEW' as const, 'ENRICHING' as const],
    description: 'Crawl and extract contact pages across sites.',
    defaultToolName: '',
    discoveredToolsJson: JSON.stringify([
      { name: 'firecrawl_scrape', description: 'Scrape URL' },
      { name: 'firecrawl_extract', description: 'Extract structured JSON' },
    ]),
  };

  const razorpayBilling = {
    ...apolloUniversal,
    connectorId: 'mcp_razorpay',
    scopeId: 'ALL',
    catalogId: 'razorpay_payments',
    name: 'Razorpay / Payment Ops',
    provider: 'Razorpay',
    category: 'Billing & Payments',
    lifecycleStages: ['PROPOSAL' as const],
    description: 'Invoice and payment links for India B2B FX billing.',
    defaultToolName: 'create_payment_link',
  };

  // Universal connector applies to both scopes
  const apolloScopes = getApplicableScopesForConnector(apolloUniversal, [b2bFxScope, individualScope]);
  assert.equal(apolloScopes.length, 2);

  // Firecrawl applies to Stage 2 crawl and resolves crawl tool automatically even without defaultToolName
  assert.equal(resolveMcpToolForStage(firecrawlWebResearch, 'stage_2_crawl'), 'firecrawl_scrape');
  const stage2ForIndividual = getApplicableMcpConnectorsForScope(
    [apolloUniversal, firecrawlWebResearch, razorpayBilling],
    individualScope,
    { stage: 'stage_2_crawl', allowCrossScopeAll: true },
  );
  assert.equal(stage2ForIndividual.length, 1);
  assert.equal(stage2ForIndividual[0].connector.connectorId, 'mcp_firecrawl');

  // Razorpay billing applies to cross-border FX B2B scope but not individual student coaching scope
  const razorpayForFx = evaluateMcpConnectorForScope(razorpayBilling, b2bFxScope);
  const razorpayForStudents = evaluateMcpConnectorForScope(razorpayBilling, individualScope);
  assert.equal(razorpayForFx.applicable, true);
  assert.equal(razorpayForStudents.applicable, false);

  // Stage 4 enrich for B2B FX scope includes all three applicable connectors
  const stage4ForFx = getApplicableMcpConnectorsForScope(
    [apolloUniversal, firecrawlWebResearch, razorpayBilling],
    b2bFxScope,
    { stage: 'stage_4_enrich', requireRunnableTool: true, allowCrossScopeAll: true },
  );
  assert.equal(stage4ForFx.length, 3);
});

test('Email-keyed access reconciliation logically supersedes given vs taken rights with 2 personas and 2 right levels', () => {
  assert.equal(normalizeEmailKey('  Alice.Ops@JFS.IN  '), 'alice.ops@jfs.in');

  // 1. Existing Super Admin demoted to Business User -> strips allScopes & super_admin, preserves name/notes
  const existingSuperAdmin = reconcileAccessGrant(null, {
    email: 'Alice.Ops@JFS.IN',
    displayName: 'Alice Operations',
    notes: 'Initial bootstrap lead',
    role: 'admin',
    userType: 'super_admin',
    allScopes: true,
    canView: true,
    canRun: true,
    canDownload: true,
  });
  assert.equal(existingSuperAdmin.grantId, 'alice.ops@jfs.in');
  assert.equal(existingSuperAdmin.allScopes, true);
  assert.deepEqual(existingSuperAdmin.allowedUserTypes, ['super_admin', 'business']);

  const demoted = reconcileAccessGrant(existingSuperAdmin, {
    email: 'alice.ops@jfs.in',
    displayName: '',
    notes: '',
    role: 'operator',
    userType: 'business',
    allScopes: false,
    allowedScopeIds: ['scope_a', 'scope_b'],
    canView: true,
    canRun: true,
    canDownload: false,
  });
  assert.equal(demoted.displayName, 'Alice Operations');
  assert.equal(demoted.notes, 'Initial bootstrap lead');
  assert.equal(demoted.role, 'operator');
  assert.equal(demoted.allScopes, false);
  assert.equal(demoted.userType, 'business');
  assert.deepEqual(demoted.allowedUserTypes, ['business']);
  assert.deepEqual(demoted.allowedScopeIds, ['scope_a', 'scope_b']);
  assert.equal(demoted.canDownload, false);

  const demoteDiff = diffAccessRights(
    existingSuperAdmin,
    demoted,
    new Map([
      ['scope_a', 'Scope Alpha'],
      ['scope_b', 'Scope Beta'],
    ]),
  );
  assert.equal(demoteDiff.isUpdate, true);
  assert.equal(demoteDiff.hasChanges, true);
  assert.ok(demoteDiff.taken.some((item) => item.includes('Super Admin')));
  assert.ok(demoteDiff.taken.includes('All Scopes'));
  assert.ok(demoteDiff.taken.includes('Download'));

  // 2. Taking canView cascades to canRun=false, canDownload=false, role=viewer (Read-Only)
  const noView = reconcileAccessGrant(demoted, {
    email: 'alice.ops@jfs.in',
    mode: 'merge',
    canView: false,
  });
  assert.equal(noView.canView, false);
  assert.equal(noView.canRun, false);
  assert.equal(noView.canDownload, false);
  assert.equal(noView.role, 'viewer');

  // 3. Switching to accessLevel: 'full' sets View + Run + Download cleanly
  const fullAccessGrant = reconcileAccessGrant(noView, {
    email: 'alice.ops@jfs.in',
    mode: 'merge',
    accessLevel: 'full',
  });
  assert.equal(fullAccessGrant.canView, true);
  assert.equal(fullAccessGrant.canRun, true);
  assert.equal(fullAccessGrant.canDownload, true);
  assert.equal(fullAccessGrant.role, 'operator');

  // 4. Switching to accessLevel: 'read_only' supersedes full rights back to viewer (view-only)
  const readOnlyGrant = reconcileAccessGrant(fullAccessGrant, {
    email: 'alice.ops@jfs.in',
    mode: 'merge',
    accessLevel: 'read_only',
  });
  assert.equal(readOnlyGrant.role, 'viewer');
  assert.equal(readOnlyGrant.canRun, false);
  assert.equal(readOnlyGrant.canDownload, false);
  assert.equal(readOnlyGrant.canView, true);

  // 5. Conflicting give vs take in merge mode: revoke supersedes grant, remove supersedes add
  const conflicted = reconcileAccessGrant(fullAccessGrant, {
    email: 'alice.ops@jfs.in',
    mode: 'merge',
    grantRights: ['run', 'download', 'super_admin'],
    revokeRights: ['run', 'super_admin'],
    addScopeIds: ['scope_c', 'scope_d'],
    removeScopeIds: ['scope_a', 'scope_c'],
  });
  assert.equal(conflicted.canRun, false);
  assert.equal(conflicted.role, 'viewer');
  assert.equal(conflicted.canDownload, true);
  assert.equal(conflicted.userType, 'business');
  assert.deepEqual(conflicted.allowedUserTypes, ['business']);
  assert.deepEqual(conflicted.allowedScopeIds, ['scope_b', 'scope_d']);
});

test('Vantage assistant allows Business Users to create & run own scopes while strictly blocking code edits and admin actions', () => {
  const businessContext = {
    activeTab: 'home' as const,
    activeScope: {
      scopeId: 'scope_biz_owned',
      name: 'Business Own Scope',
      description: 'Business user created Fintech SaaS scope.',
      targetDomain: 'Fintech SaaS',
      entityLabel: 'Companies',
      status: 'active' as const,
      maxLeadsPerRun: 50,
      concurrency: 4,
      dailyEmailTarget: 50,
      aiMode: 'lite_hybrid' as const,
      autoEnrichTier1And2: true,
      enableSearchGrounding: true,
      targetAudiences: ['Businesses (B2B Companies)'],
      enabledSources: ['clutch_agencies_in'],
      evaluatorPromptContext: 'Fintech SaaS qualification context.',
    },
    availableScopes: [
      {
        scopeId: 'scope_biz_owned',
        name: 'Business Own Scope',
        status: 'active' as const,
        targetDomain: 'Fintech SaaS',
        canAdmin: true,
      },
    ],
    activeRules: [],
    customSources: [],
    builtInSourceIds: ['clutch_agencies_in'],
    metrics: {
      totalLeads: 10,
      qualifiedLeads: 4,
      enrichedLeads: 3,
      pendingEnrichLeads: 1,
      excludedLeads: 5,
      totalContacts: 6,
      activeMcpConnectors: 1,
      recentRunsCount: 1,
    },
    permissions: {
      email: 'biz@company.com',
      userType: 'business' as const,
      availableUserTypes: ['business' as const],
      roleLabel: 'Business User',
      isGlobalAdmin: false,
      isSuperAdmin: false,
      canEditCode: false,
      canCreateScope: true,
      canAdminActiveScope: true,
      canView: true,
      canRun: true,
      canDownload: true,
      allScopes: false,
      allowedScopeIds: ['scope_biz_owned'],
    },
  };

  const normalized = normalizeAssistantResponse(
    {
      reply: 'Opening Create Scope and preparing a discovery run on your owned scope.',
      actions: [
        {
          type: 'navigate',
          label: 'Open Create Scope',
          summary: 'Open the Create Scope wizard.',
          payload: { tab: 'create-scope' },
        },
        {
          type: 'run_pipeline',
          label: 'Run Owned Scope',
          summary: 'Run discovery on Business Own Scope.',
          payload: {},
        },
        {
          type: 'navigate',
          label: 'Open Team Access',
          summary: 'Blocked for Business User.',
          payload: { tab: 'admin-access' },
        },
        {
          type: 'inspect_code_file',
          label: 'Inspect App.tsx',
          summary: 'Blocked for Business User.',
          payload: { filePath: 'src/App.tsx' },
        },
        {
          type: 'edit_code_file',
          label: 'Edit App.tsx',
          summary: 'Blocked for Business User.',
          payload: { filePath: 'src/App.tsx', findText: 'a', replaceText: 'b' },
        },
        {
          type: 'grant_scope_access',
          label: 'Grant Access',
          summary: 'Blocked for Business User.',
          payload: { email: 'x@y.com', role: 'operator', userType: 'business' },
        },
      ],
      suggestedFollowUps: ['Open Create Scope'],
    },
    businessContext,
  );

  assert.equal(normalized.actions.length, 2);
  assert.equal(normalized.actions[0].type, 'navigate');
  assert.equal(normalized.actions[0].payload.tab, 'create-scope');
  assert.equal(normalized.actions[1].type, 'run_pipeline');
  assert.equal(normalized.actions[1].requiresConfirmation, true);
});

test('Stage 1 and Stage 3 strictly harvest only real companies or individuals and block articles/news/editorial pages on Bill Pay scope', () => {
  const billPayScope = {
    scopeId: 'scope_bill_pay',
    scopeName: 'India Bill Pay & BBPS Utility Billers',
    description: 'Find Indian B2B bill payment companies, BBPS operating units, and utility billers.',
    targetDomain: 'Bill Pay, BBPS, Utility Payments, Fintech',
    entityLabel: 'Company',
    targetAudiences: ['Businesses (B2B Companies)', 'Enterprises & Corporates'],
  };

  // 1. News/media/editorial/regulatory domains are blocked
  assert.equal(isNewsMediaOrEditorialDomain('economictimes.indiatimes.com'), true);
  assert.equal(isNewsMediaOrEditorialDomain('livemint.com'), true);
  assert.equal(isNewsMediaOrEditorialDomain('moneycontrol.com'), true);
  assert.equal(isNewsMediaOrEditorialDomain('inc42.com'), true);
  assert.equal(isNewsMediaOrEditorialDomain('npci.org.in'), true);
  assert.equal(isNewsMediaOrEditorialDomain('rbi.org.in'), true);
  assert.equal(isNewsMediaOrEditorialDomain('setu.co'), false);
  assert.equal(isNewsMediaOrEditorialDomain('billdesk.com'), false);

  // 2. Article/blog/guide URLs are blocked while company root URLs & person bio URLs are preserved
  assert.equal(
    looksLikeArticleOrEditorialUrl('https://fintechvendor.in/blog/how-to-pay-electricity-bill-online'),
    true,
  );
  assert.equal(
    looksLikeArticleOrEditorialUrl('https://paymentsguide.in/2025/02/bbps-utility-bill-pay-rules'),
    true,
  );
  assert.equal(
    looksLikeArticleOrEditorialUrl('https://portal.in/how-to-pay-broadband-bill-online-india'),
    true,
  );
  assert.equal(looksLikeArticleOrEditorialUrl('https://setu.co/'), false);
  assert.equal(looksLikeArticleOrEditorialUrl('https://billdesk.com'), false);
  assert.equal(
    looksLikeArticleOrEditorialUrl('https://heartclinic.in/doctors/dr-ananya-rao', {
      personOnly: true,
    }),
    false,
  );

  // 3. Article headlines, listicles, questions, and nav anchors are blocked; real names pass
  assert.equal(looksLikeArticleOrGenericTitle('How to Pay Electricity Bill Online in India'), true);
  assert.equal(looksLikeArticleOrGenericTitle('Top 10 Bill Payment Apps in 2025'), true);
  assert.equal(looksLikeArticleOrGenericTitle('What is Bharat Bill Payment System?'), true);
  assert.equal(
    looksLikeArticleOrGenericTitle('RBI announces new BBPS guidelines for utility billers'),
    true,
  );
  assert.equal(looksLikeArticleOrGenericTitle('Read More'), true);
  assert.equal(looksLikeArticleOrGenericTitle('Setu Fintech Technologies Pvt Ltd'), false);
  assert.equal(looksLikeArticleOrGenericTitle('Dr. Ananya Rao'), false);

  // 4. HTML extraction drops embedded NewsArticle JSON-LD, news links, blog links, and article headlines
  const mixedDirectoryHtml = `<!doctype html><html><head>
    <script type="application/ld+json">
      [
        {"@type":"NewsArticle","name":"RBI expands BBPS bill payments","url":"https://livemint.com/money/rbi-bbps-article"},
        {"@type":"Organization","name":"Setu Payments","url":"https://setu.co"}
      ]
    </script>
  </head><body>
    <a href="https://inc42.com/buzz/bill-pay-startups/">How Bill Pay Startups Are Growing</a>
    <a href="https://paygrid.in/blog/top-10-bill-pay-apps">Top 10 Bill Pay Apps</a>
    <a href="https://paygrid.in">PayGrid Solutions</a>
    <a href="https://billflow.in">How to Pay Water Bills Online</a>
  </body></html>`;
  const extracted = detectAndExtractFromResponseBody({
    body: mixedDirectoryHtml,
    contentType: 'text/html',
    url: 'https://fintechdirectory.in/bill-pay',
    source: { sourceId: 'bill_dir', name: 'Bill Pay Directory' },
    limit: 20,
    seen: new Set(),
  });
  assert.deepEqual(
    extracted.candidates.map((c) => c.domain).sort(),
    ['paygrid.in', 'setu.co'],
  );

  // 5. filterCandidateForScope rejects news/article candidates on company scopes too
  const newsCandidate = {
    leadId: 'L1',
    domain: 'livemint.com',
    companyName: 'Livemint',
    city: 'Mumbai',
    country: 'India',
    sourceId: 's1',
    sourceName: 'Test',
    sourceCategory: 'SCOPE_GROUNDED_WEB',
    sourceUrl: 'https://livemint.com/money/personal-finance/bbps-guide',
    rawCardPayload: '{}',
  };
  const articleTitleCandidate = {
    ...newsCandidate,
    domain: 'billtips.in',
    companyName: 'How to Pay Your Electricity Bill Online via BBPS',
    sourceUrl: 'https://billtips.in',
  };
  const validCompanyCandidate = {
    ...newsCandidate,
    domain: 'setu.co',
    companyName: 'Setu',
    sourceUrl: 'https://setu.co',
  };
  assert.equal(filterCandidateForScope(newsCandidate, billPayScope), false);
  assert.equal(filterCandidateForScope(articleTitleCandidate, billPayScope), false);
  assert.equal(filterCandidateForScope(validCompanyCandidate, billPayScope), true);

  // 6. Stage 3 deterministic pre-screen rejects news/editorial pages with NON_ENTITY_ARTICLE
  const articleAudit = preScreenLeadDeterministic({
    domain: 'fintechblog.in',
    companyName: 'Fintechblog',
    scopeId: billPayScope.scopeId,
    scopeName: billPayScope.scopeName,
    scopeDescription: billPayScope.description,
    targetDomain: billPayScope.targetDomain,
    entityLabel: billPayScope.entityLabel,
    targetAudiences: billPayScope.targetAudiences,
    pages: [
      {
        url: 'https://fintechblog.in/articles/how-bbps-works-in-india',
        subpath: '/',
        httpStatus: 200,
        sha256Hash: 'abc',
        pageTitle: 'How to Pay Utility Bills Online Using BBPS in 2025',
        extractedTextClean:
          'Published on Jan 10, 2025 · 5 min read · By Staff Reporter · Related Articles · Share this article. [PageType: EditorialArticle]',
        emails: [],
        phones: [],
        currencies: ['INR (₹)'],
        techStack: [],
        legalMentions: [],
      },
    ],
  });
  assert.ok(articleAudit);
  assert.equal(articleAudit.qualificationTier, 'TIER_4_FAIL');
  assert.equal(articleAudit.isExcluded, true);
  assert.equal(articleAudit.isQualified, false);
  assert.deepEqual(articleAudit.triggeredExclusions, ['NON_ENTITY_ARTICLE']);

  // 7. Genuine operating Bill Pay company passes Stage 3 pre-screen to AI audit (returns null)
  const validCompanyPre = preScreenLeadDeterministic({
    domain: 'setu.co',
    companyName: 'Setu',
    scopeId: billPayScope.scopeId,
    scopeName: billPayScope.scopeName,
    scopeDescription: billPayScope.description,
    targetDomain: billPayScope.targetDomain,
    entityLabel: billPayScope.entityLabel,
    targetAudiences: billPayScope.targetAudiences,
    pages: [
      {
        url: 'https://setu.co/',
        subpath: '/',
        httpStatus: 200,
        sha256Hash: 'def',
        pageTitle: 'Setu — BBPS Bill Payment & Financial Infrastructure APIs',
        extractedTextClean:
          'Setu (BrokenTusk Technologies Private Limited) provides BBPS bill pay APIs, merchant onboarding, enterprise pricing, and API documentation. Book a demo or contact sales.',
        emails: ['sales@setu.co'],
        phones: [],
        currencies: ['INR (₹)'],
        techStack: [],
        legalMentions: ['BrokenTusk Technologies Private Limited'],
      },
    ],
  });
  assert.equal(validCompanyPre, null);

  // 8. assignDeterministicTier preserves NON_ENTITY_ARTICLE even when custom scope defines only E1
  const customRules = [
    {
      ruleId: 'r_e1',
      scopeId: billPayScope.scopeId,
      ownerId: 'u1',
      category: 'EXCLUSION' as const,
      code: 'E1',
      name: 'Off-target',
      description: 'Off-target business',
      purposeCode: '',
      billingModel: '',
      sortOrder: 1,
      enabled: true,
      isBuiltIn: false,
      isDeleted: false,
    },
  ];
  const assigned = assignDeterministicTier({
    parsed: {
      icpSegment: 'UNCLASSIFIED',
      g1Pass: false,
      g2Pass: false,
      g3Pass: false,
      g4Pass: true,
      g5Pass: false,
      g6Pass: false,
      g7Pass: true,
      triggeredExclusions: ['NON_ENTITY_ARTICLE'],
      matchedSignals: [],
    },
    activeRules: customRules,
  });
  assert.equal(assigned.qualificationTier, 'TIER_4_FAIL');
  assert.equal(assigned.isExcluded, true);
  assert.deepEqual(assigned.triggeredExclusions, ['NON_ENTITY_ARTICLE']);
});

test('leadOperations handles scope-run lead selection, bulk delete permission partitioning, and criteria-change re-audit / additional enrichment', () => {
  const makeLead = (overrides: Partial<LeadMasterRecord>): LeadMasterRecord => ({
    leadId: 'lead_1',
    ownerId: 'user_a',
    scopeId: 'scope_billpay',
    lastRunId: 'run_101',
    domain: 'example-billpay.in',
    companyName: 'Example BillPay Pvt Ltd',
    city: 'Mumbai',
    country: 'India',
    pipelineStatus: 'AUDITED',
    qualificationTier: 'TIER_3_REVIEW',
    icpSegment: 'ICP-01',
    isExcluded: false,
    isQualified: false,
    triggeredExclusions: [],
    matchedSignalsCount: 1,
    discoverySourceCount: 1,
    crawlPagesCount: 3,
    contactsCount: 0,
    mxValid: true,
    estimatedTicketUsd: 0,
    estimatedHeadcount: 25,
    annualSavingsUsd: 0,
    annualSavingsInr: 0,
    purposeCode: '',
    legalName: '',
    cin: '',
    primaryEmail: '',
    primaryPhone: '',
    summary: '',
    usedFallback: false,
    activeProvider: 'gemini',
    activeModel: 'gemini-3.5-flash-lite',
    modelNotice: '',
    ...overrides,
  });

  const sampleLeads: LeadMasterRecord[] = [
    makeLead({
      leadId: 'L1',
      ownerId: 'user_a',
      scopeId: 'scope_billpay',
      lastRunId: 'run_101',
      qualificationTier: 'TIER_1_CLEAN',
      pipelineStatus: 'ENRICHED',
    }),
    makeLead({
      leadId: 'L2',
      ownerId: 'user_b',
      scopeId: 'scope_billpay',
      lastRunId: 'run_101',
      qualificationTier: 'TIER_3_REVIEW',
      pipelineStatus: 'AUDITED',
    }),
    makeLead({
      leadId: 'L3',
      ownerId: 'user_a',
      scopeId: 'scope_billpay',
      lastRunId: 'run_202',
      qualificationTier: 'TIER_4_FAIL',
      pipelineStatus: 'AUDITED',
    }),
    makeLead({
      leadId: 'L4',
      ownerId: 'user_a',
      scopeId: 'scope_other',
      lastRunId: 'run_101',
      qualificationTier: 'TIER_1_CLEAN',
      pipelineStatus: 'AUDITED',
    }),
  ];

  // 1. Run-based lead selection strictly scopes by scopeId + runId
  const run101Leads = selectLeadsForScopeRun(sampleLeads, 'scope_billpay', 'run_101');
  assert.deepEqual(
    run101Leads.map((l) => l.leadId),
    ['L1', 'L2'],
  );

  // 2. Bulk delete summary partitions deletable vs permission-blocked leads accurately
  const deleteSummary = computeBulkDeleteSummary(
    sampleLeads,
    ['L1', 'L2', 'L3', 'NON_EXISTENT'],
    (lead) => lead.ownerId === 'user_a',
  );
  assert.equal(deleteSummary.requestedCount, 3);
  assert.deepEqual(deleteSummary.deletableIds, ['L1', 'L3']);
  assert.deepEqual(
    deleteSummary.blockedLeads.map((l) => l.leadId),
    ['L2'],
  );

  // 3. Criteria-change lead selection supports selected IDs (order-preserved), non_qualified_only, and run filtering
  const selectedOrdered = selectLeadsForCriteriaReEnrichment(sampleLeads, 'scope_billpay', {
    targetLeadIds: ['L3', 'L1'],
  });
  assert.deepEqual(
    selectedOrdered.map((l) => l.leadId),
    ['L3', 'L1'],
  );

  const nonQualOnly = selectLeadsForCriteriaReEnrichment(sampleLeads, 'scope_billpay', {
    mode: 'non_qualified_only',
  });
  assert.deepEqual(
    nonQualOnly.map((l) => l.leadId),
    ['L2', 'L3'],
  );

  const run202Only = selectLeadsForCriteriaReEnrichment(sampleLeads, 'scope_billpay', {
    runId: 'run_202',
  });
  assert.deepEqual(
    run202Only.map((l) => l.leadId),
    ['L3'],
  );

  // 4. Stage 4 execution rules for criteria-change re-audit (from_stage_3_to_4) and forced additional enrichment
  assert.equal(
    shouldExecuteStage4ForLead({
      stageMode: 'from_stage_3_to_4',
      effectiveTier: 'TIER_1_CLEAN',
      existingPipelineStatus: 'AUDITED',
      skipAlreadyEnriched: true,
    }),
    true,
  );
  assert.equal(
    shouldExecuteStage4ForLead({
      stageMode: 'from_stage_3_to_4',
      effectiveTier: 'TIER_1_CLEAN',
      existingPipelineStatus: 'ENRICHED',
      skipAlreadyEnriched: true,
    }),
    false,
  );
  assert.equal(
    shouldExecuteStage4ForLead({
      stageMode: 'from_stage_3_to_4',
      effectiveTier: 'TIER_1_CLEAN',
      existingPipelineStatus: 'ENRICHED',
      skipAlreadyEnriched: false,
    }),
    true,
  );
  assert.equal(
    shouldExecuteStage4ForLead({
      stageMode: 'from_stage_3_to_4',
      effectiveTier: 'TIER_4_FAIL',
      existingPipelineStatus: 'AUDITED',
      skipAlreadyEnriched: false,
    }),
    false,
  );
  // Explicit forceEnrichAll in stage_4_enrich lets operator run additional enrichment even on TIER_3_REVIEW
  assert.equal(
    shouldExecuteStage4ForLead({
      stageMode: 'stage_4_enrich',
      effectiveTier: 'TIER_3_REVIEW',
      existingPipelineStatus: 'AUDITED',
      forceEnrichAll: true,
    }),
    true,
  );
});

test('Stage 1 strictly harvests company or person names only (never raw URL links, nav/footer links, or CTA text)', () => {
  // 1. URL/domain/CTA link label detector blocks raw URLs & generic anchor text, allows real entities
  assert.equal(looksLikeUrlOrLinkLabel('https://acmecorp.in/products'), true);
  assert.equal(looksLikeUrlOrLinkLabel('www.acmecorp.in'), true);
  assert.equal(looksLikeUrlOrLinkLabel('acmecorp.in'), true);
  assert.equal(looksLikeUrlOrLinkLabel('acmecorp.in/about-us'), true);
  assert.equal(looksLikeUrlOrLinkLabel('company-brochure.pdf'), true);
  assert.equal(looksLikeUrlOrLinkLabel('Visit Website'), true);
  assert.equal(looksLikeUrlOrLinkLabel('Official Site'), true);
  assert.equal(looksLikeUrlOrLinkLabel('View Profile'), true);
  assert.equal(looksLikeUrlOrLinkLabel('Google Play'), true);
  assert.equal(looksLikeUrlOrLinkLabel('Powered by WordPress'), true);
  assert.equal(looksLikeUrlOrLinkLabel('12345'), true);
  assert.equal(looksLikeUrlOrLinkLabel('Setu Fintech Technologies'), false);
  assert.equal(looksLikeUrlOrLinkLabel('Dr. Ananya Rao'), false);

  // 2. Asset/PDF/mailto/tel links and utility shorteners/job boards are rejected
  assert.equal(looksLikeArticleOrEditorialUrl('https://setu.co/brochure.pdf'), true);
  assert.equal(looksLikeArticleOrEditorialUrl('https://setu.co/logo.svg'), true);
  assert.equal(looksLikeArticleOrEditorialUrl('mailto:info@setu.co'), true);
  assert.equal(isDirectoryOrSocialDomain('wa.me'), true);
  assert.equal(isDirectoryOrSocialDomain('goo.gl'), true);
  assert.equal(isDirectoryOrSocialDomain('naukri.com'), true);

  // 3. HTML directory extraction strips header/nav/footer, drops bare URL & unanchored CTA links,
  //    recovers entity name from single-entity card heading, and respects company-only vs person-only scope
  const directoryHtml = `<!doctype html><html><head>
    <script type="application/ld+json">
      [
        {"@type":"Organization","name":"Setu Fintech","url":"https://setu.co"},
        {"@type":"Person","name":"Dr. Ananya Rao","jobTitle":"Cardiologist","url":"https://heartclinic.in/doctors/dr-ananya-rao"}
      ]
    </script>
  </head><body>
    <header><nav><a href="https://headerpartner.in">Header Partner</a></nav></header>
    <main>
      <a href="https://rawurlonly.in">https://rawurlonly.in</a>
      <a href="https://baredomain.in">www.baredomain.in</a>
      <a href="https://orphancta.in">Visit Website</a>
      <a href="https://pdfonly.in/profile.pdf">Acme Brochure</a>
      <a href="https://wa.me/919999999999">WhatsApp Us</a>
      <article class="company-card">
        <h3>PayGrid Technologies</h3>
        <a href="https://paygrid.in">Visit Website</a>
      </article>
      <a href="https://billdesk.com">BillDesk</a>
    </main>
    <footer><a href="https://footerwidget.in">Footer Widget Corp</a></footer>
  </body></html>`;

  const companyScope = {
    scopeId: 'scope_billpay_org',
    scopeName: 'India Bill Pay Companies',
    description: 'Target B2B bill payment companies and BBPS operators in India',
    targetDomain: 'Bill Pay, Fintech',
    entityLabel: 'Company',
    targetAudiences: ['Businesses (B2B Companies)'],
  };

  const orgRes = detectAndExtractFromResponseBody({
    body: directoryHtml,
    contentType: 'text/html',
    url: 'https://fintechdir.in/members',
    source: { sourceId: 'dir_1', name: 'Fintech Directory' },
    limit: 20,
    seen: new Set(),
    scopeContext: companyScope,
  });

  // Only real operating companies inside <main> + Organization JSON-LD are kept; Person JSON-LD, header, footer, raw URLs, orphan CTA, PDF, and wa.me are dropped
  assert.deepEqual(
    orgRes.candidates.map((c) => `${c.companyName}|${c.domain}`).sort(),
    ['BillDesk|billdesk.com', 'PayGrid Technologies|paygrid.in', 'Setu Fintech|setu.co'],
  );
  assert.ok(orgRes.cleanMainText.includes('PayGrid Technologies'));
  assert.equal(orgRes.cleanMainText.includes('Header Partner'), false);
  assert.equal(orgRes.cleanMainText.includes('Footer Widget Corp'), false);

  // Person-only scope extracts ONLY the matching Person entity (drops Organization JSON-LD and company links)
  const personScope = {
    scopeId: 'scope_doctors_only',
    scopeName: 'India Cardiologists',
    description: 'Find real individual doctors and cardiologists in India',
    targetDomain: 'Healthcare, Cardiology',
    entityLabel: 'Doctor',
    targetAudiences: ['Doctors & Clinicians'],
  };

  const personRes = detectAndExtractFromResponseBody({
    body: directoryHtml,
    contentType: 'text/html',
    url: 'https://fintechdir.in/members',
    source: { sourceId: 'dir_1', name: 'Medical Directory' },
    limit: 20,
    seen: new Set(),
    scopeContext: personScope,
  });

  assert.equal(personRes.candidates.length, 1);
  assert.ok(personRes.candidates[0].companyName.startsWith('Dr. Ananya Rao'));
  assert.equal(personRes.candidates[0].domain, 'heartclinic.in');
});

test('discoverCandidates mandatorily harvests ALL scope source URLs and balances representation via round-robin', async () => {
  const scopeContext = {
    scopeId: 'scope_multi_src',
    scopeName: 'India B2B SaaS Companies',
    description: 'Find active Indian B2B SaaS companies from mandatory scope directories',
    targetDomain: 'B2B SaaS',
    entityLabel: 'Company',
    targetAudiences: ['Businesses (B2B Companies)'],
    enableSearchGrounding: false,
  };

  // Three mandatory scope custom sources — source A alone has 4 leads (more than targetTotalLeads=4),
  // yet sources B and C MUST still be harvested and represented cleanly via round-robin!
  const customSources = [
    {
      sourceId: 'src_a',
      scopeId: 'scope_multi_src',
      ownerId: 'u1',
      name: 'Mandatory Source A',
      accessPattern: 'MANUAL_LIST' as const,
      endpointUrl: '',
      jsonArrayPath: '',
      jsonWebsiteField: '',
      jsonNameField: '',
      jsonCityField: '',
      cssLinkSelector: '',
      manualListText:
        'Alpha Cloud | https://alphacloud.in\nBeta SaaS | https://betasaas.in\nGamma Ops | https://gammaops.in\nDelta Stack | https://deltastack.in',
      enabled: true,
      createdAt: '',
      updatedAt: '',
    },
    {
      sourceId: 'src_b',
      scopeId: 'scope_multi_src',
      ownerId: 'u1',
      name: 'Mandatory Source B',
      accessPattern: 'MANUAL_LIST' as const,
      endpointUrl: '',
      jsonArrayPath: '',
      jsonWebsiteField: '',
      jsonNameField: '',
      jsonCityField: '',
      cssLinkSelector: '',
      manualListText: 'Epsilon Pay | https://epsilonpay.in\nZeta Works | https://zetaworks.in',
      enabled: true,
      createdAt: '',
      updatedAt: '',
    },
    {
      sourceId: 'src_c',
      scopeId: 'scope_multi_src',
      ownerId: 'u1',
      name: 'Mandatory Source C',
      accessPattern: 'MANUAL_LIST' as const,
      endpointUrl: '',
      jsonArrayPath: '',
      jsonWebsiteField: '',
      jsonNameField: '',
      jsonCityField: '',
      cssLinkSelector: '',
      manualListText: 'Omega Data | https://omegadata.in',
      enabled: true,
      createdAt: '',
      updatedAt: '',
    },
  ];

  const res = await discoverCandidates({
    sourceIds: [],
    customSources,
    targetTotalLeads: 4,
    scopeContext,
  });

  // All 3 mandatory sources were processed and appear in sourceStats in configured order
  assert.deepEqual(
    res.sourceStats.slice(0, 3).map((s) => s.sourceId),
    ['src_a', 'src_b', 'src_c'],
  );
  assert.equal(res.mandatorySourcesCount, 3);
  assert.equal(res.candidates.length, 4);

  // Round-robin guarantees every mandatory scope source is represented in the trimmed output
  const representedSources = new Set(res.candidates.map((c) => c.sourceId));
  assert.equal(representedSources.has('src_a'), true);
  assert.equal(representedSources.has('src_b'), true);
  assert.equal(representedSources.has('src_c'), true);

  // Direct unit check on selectBalancedCandidates prioritizing mandatory scope buckets over secondary sources
  const makeCand = (domain: string, sourceId: string) => ({
    leadId: domain,
    domain,
    companyName: domain.split('.')[0].toUpperCase() + ' Corp',
    city: 'Bengaluru',
    country: 'India',
    sourceId,
    sourceName: sourceId,
    sourceCategory: 'CUSTOM',
    sourceUrl: `https://${domain}`,
    rawCardPayload: '{}',
  });
  const balanced = selectBalancedCandidates({
    mandatorySourceOrder: ['m1', 'm2'],
    mandatoryBuckets: new Map([
      ['m1', [makeCand('a1.in', 'm1'), makeCand('a2.in', 'm1'), makeCand('a3.in', 'm1')]],
      ['m2', [makeCand('b1.in', 'm2'), makeCand('b2.in', 'm2')]],
    ]),
    secondaryCandidates: [makeCand('sec1.in', 'builtin')],
    targetTotalLeads: 4,
    personOnly: false,
  });
  assert.deepEqual(
    balanced.map((c) => c.domain),
    ['a1.in', 'b1.in', 'a2.in', 'b2.in'],
  );
});

test('Scope improvement intents, canonical URL matching, and gate rule merging apply reliably to sources and gates', () => {
  // 1. "Remove or replace N non-working source URLs" MUST require AI replacement source discovery
  const brokenSourceIntent = classifyImprovementIntents([
    'Remove or replace 2 non-working source URLs (Old Directory A, Old Directory B).',
  ]);
  assert.equal(brokenSourceIntent.needsRemoveBrokenUrls, true);
  assert.equal(brokenSourceIntent.needsAddUrls, true);
  assert.equal(brokenSourceIntent.requiresAi, true);

  // Pure operational toggle stays deterministic-only
  const pureToggleIntent = classifyImprovementIntents([
    'Enable "Auto-Enrich Qualified Leads" so contact emails are collected automatically.',
    'Increase Leads / Run from 40 to at least 120.',
  ]);
  assert.equal(pureToggleIntent.requiresAi, false);

  // 2. Canonical URL normalization matches http/https, www., and trailing slashes for broken-source removal
  assert.equal(
    normalizeSourceUrlKey('https://www.PaymentsCouncil.in/our-members/'),
    normalizeSourceUrlKey('http://paymentscouncil.in/our-members'),
  );
  const detPlan = buildDeterministicScopeImprovement(
    {
      name: 'Indian Fintech BBPS',
      description: 'Indian fintech payment aggregators and billers.',
      targetDomain: 'Fintech, Payments',
      enabledSources: [],
      customSources: [
        {
          name: 'Broken Portal',
          endpointUrl: 'http://www.dead-portal.in/list/',
          accessPattern: 'SSR_HTML',
          enabled: true,
        },
      ],
      sourceProbes: [
        {
          name: 'Broken Portal',
          url: 'https://dead-portal.in/list',
          status: 'unreachable',
          httpStatus: 404,
          note: 'HTTP 404',
        },
      ],
      rules: [
        { category: 'GATE', code: 'G1', name: 'Gate 1', enabled: true },
        { category: 'GATE', code: 'G2', name: 'Gate 2', enabled: true },
        { category: 'GATE', code: 'G3', name: 'Gate 3', enabled: true },
        { category: 'GATE', code: 'G4', name: 'Gate 4', enabled: true },
        { category: 'GATE', code: 'G5', name: 'Gate 5', enabled: true },
        { category: 'GATE', code: 'G6', name: 'Gate 6', enabled: true },
      ],
    },
    [
      'Remove or replace 1 non-working source URL (Broken Portal).',
      'Reduce excess hard gates to 3-5 core gates and convert secondary gates to signals.',
    ],
  );
  assert.equal(detPlan.customSourceUrlsToRemove.length, 1);
  assert.equal(detPlan.customSourceUrlsToRemove[0].endpointUrl, 'http://www.dead-portal.in/list/');
  assert.equal(detPlan.rulesToUpdate.length, 1);
  assert.equal(detPlan.rulesToUpdate[0].code, 'G6');
  assert.equal(detPlan.rulesToUpdate[0].newCategory, 'SIGNAL');

  // 3. Merging deterministic hard-gate rebalancing with AI rule tweaks preserves BOTH
  const mergedUpdates = mergeScopeRuleUpdates(
    [
      { code: 'G6', newCategory: 'SIGNAL', reason: 'Deterministic rebalance' },
      { code: 'G7', newCategory: 'SIGNAL', reason: 'Deterministic rebalance' },
    ],
    [
      { code: 'G1', description: 'Refined Indian HQ verification', reason: 'AI clarification' },
      { code: 'Gate 06', name: 'Optional Mobile App', reason: 'AI rename' },
    ],
  );
  assert.equal(mergedUpdates.length, 3);
  const g6 = mergedUpdates.find((u) => normalizeRuleCodeKey(u.code) === 'G6');
  assert.equal(g6?.newCategory, 'SIGNAL');
  assert.equal(g6?.name, 'Optional Mobile App');
  assert.ok(mergedUpdates.some((u) => u.code === 'G7' && u.newCategory === 'SIGNAL'));
  assert.ok(mergedUpdates.some((u) => u.code === 'G1' && u.description === 'Refined Indian HQ verification'));

  // 4. Resilient rule matching & unique code allocation prevent dropping suggested gates
  const existingRules = [
    { ruleId: 'r1', code: 'ICP-01', name: 'Payment Aggregators' },
    { ruleId: 'r2', code: 'G1', name: 'India HQ' },
    { ruleId: 'r3', code: 'G-06', name: 'Mobile App' },
  ];
  assert.equal(findMatchingRuleForUpdate(existingRules, { code: 'Gate 6' })?.ruleId, 'r3');
  assert.equal(
    findMatchingRuleForUpdate(existingRules, { code: 'UNKNOWN', name: 'India HQ' })?.ruleId,
    'r2',
  );

  const usedCodes = new Set(['ICP-01', 'G1', 'G-06']);
  const nextIcp = allocateUniqueRuleCode('ICP', 'ICP-01', usedCodes);
  const nextGate = allocateUniqueRuleCode('GATE', 'G1', usedCodes);
  assert.equal(nextIcp, 'ICP-02');
  assert.equal(nextGate, 'G2');
});

test('discoverCandidates isolates broken mandatory sources and respects skipGapFill without fatal exceptions', async () => {
  const res = await discoverCandidates({
    sourceIds: [],
    customSources: [
      {
        sourceId: 'csrc_ok_manual',
        ownerId: 'u1',
        scopeId: 'scope_resilience',
        name: 'Working Manual List',
        accessPattern: 'MANUAL_LIST',
        endpointUrl: '',
        enabled: true,
        jsonArrayPath: '',
        jsonWebsiteField: '',
        jsonNameField: '',
        jsonCityField: '',
        cssLinkSelector: '',
        manualListText: 'Acme Payments | acmepay.in\nDelta Cloud | deltacloud.io',
      },
      {
        sourceId: 'csrc_broken_private',
        ownerId: 'u1',
        scopeId: 'scope_resilience',
        name: 'Blocked Private Host',
        accessPattern: 'SSR_HTML',
        endpointUrl: 'http://127.0.0.1:9/internal-only',
        enabled: true,
        jsonArrayPath: '',
        jsonWebsiteField: '',
        jsonNameField: '',
        jsonCityField: '',
        cssLinkSelector: '',
        manualListText: '',
      },
    ],
    limitPerSource: 10,
    targetTotalLeads: 20,
    skipGapFill: true,
    deadlineMs: 15_000,
    scopeContext: {
      scopeId: 'scope_resilience',
      scopeName: 'Resilience Test Scope',
      description: 'Test resilient chunked discovery',
      targetDomain: 'Fintech India',
      entityLabel: 'Company',
      enableSearchGrounding: false,
    },
  });

  assert.equal(res.candidates.length, 2);
  assert.equal(res.sourceStats.length, 2);
  const okStat = res.sourceStats.find((s) => s.sourceId === 'csrc_ok_manual');
  const brokenStat = res.sourceStats.find((s) => s.sourceId === 'csrc_broken_private');
  assert.equal(okStat?.outcome, 'WORKED');
  assert.equal(okStat?.discoveredCount, 2);
  assert.equal(brokenStat?.outcome, 'FAILED');
  assert.ok((brokenStat?.errorReason || '').length > 0);
  // skipGapFill: true must NOT append scope_grounded_discovery
  assert.equal(
    res.sourceStats.some((s) => s.sourceId === 'scope_grounded_discovery'),
    false,
  );
});

test('buildSanitizedRunAuditEntryPayload enforces firestore.rules schema bounds, valid IDs, enums, and surrogate-safe clamping', () => {
  const emojiBurst = '🚀'.repeat(600); // 1200 UTF-16 code units, 600 Unicode code points
  const boundaryFit = `${'a'.repeat(998)}🚀${'b'.repeat(200)}`; // 1000 UTF-16 units ends right after 🚀
  const boundarySplit = `${'a'.repeat(999)}🚀${'b'.repeat(200)}`; // 1000th unit would split 🚀
  const payload = buildSanitizedRunAuditEntryPayload(
    {
      ownerId: 'stale_uid',
      runId: 'run_mxo8400v_6uml9e1h',
      scopeId: 'scope with spaces/invalid!',
      sheetCategory: 'invalidCategory' as RunAuditEntryRecord['sheetCategory'],
      outcome: 'UNKNOWN' as RunAuditEntryRecord['outcome'],
      phase: 'P'.repeat(90),
      leadId: 'L'.repeat(160),
      domain: 'd'.repeat(300),
      companyName: 'C'.repeat(300),
      badge: 'B'.repeat(120),
      summary: boundaryFit,
      errorReason: emojiBurst.repeat(3),
      metricsText: 'M'.repeat(800),
      usedFallback: false,
      activeModel: 'gemini-3.5-flash-lite'.repeat(10),
    },
    'aud_mxo90dl6_47jnljpm',
    'hrWFcHH1qVXW4QvzAVoluPPqfun1',
  );

  const idRegex = /^[a-zA-Z0-9_-]{1,128}$/;
  assert.match(payload.entryId, idRegex);
  assert.match(payload.runId, idRegex);
  assert.match(payload.scopeId, idRegex);
  assert.equal(payload.ownerId, 'hrWFcHH1qVXW4QvzAVoluPPqfun1');
  assert.equal(payload.sheetCategory, 'runOverview');
  assert.equal(payload.outcome, 'FAILED');
  assert.ok(payload.phase.length <= 60);
  assert.ok(payload.leadId.length <= 128);
  assert.ok(payload.domain.length <= 255);
  assert.ok(payload.companyName.length <= 240);
  assert.ok(payload.badge.length <= 80);
  assert.equal(payload.summary.length, 1000);
  // Ensure the 1000th UTF-16 slot keeps the intact 🚀 emoji rather than an unpaired surrogate
  assert.ok(payload.summary.endsWith('🚀'));
  assert.equal(clampUnicodeStr(boundarySplit, 1000), 'a'.repeat(999));
  assert.equal(payload.errorReason.length, 1000);
  assert.equal(Array.from(payload.errorReason).length, 500);
  assert.ok(payload.metricsText.length <= 600);
  assert.ok(payload.activeModel.length <= 120);
  assert.equal(clampUnicodeStr('  hello  ', 10), 'hello');
});

test('buildCompanyContactRows and buildExportWorkbook strictly key Contacts & Export at Company level (1 row per company)', async () => {
  const sampleLeads: LeadMasterRecord[] = [
    {
      leadId: 'L_ACME',
      ownerId: 'u1',
      scopeId: 'scope_1',
      lastRunId: 'run_1',
      domain: 'www.acmecloud.in',
      companyName: 'Acme Cloud Pvt Ltd',
      city: 'Bengaluru',
      country: 'India',
      pipelineStatus: 'ENRICHED',
      qualificationTier: 'TIER_1_CLEAN',
      icpSegment: 'ICP-01',
      isExcluded: false,
      isQualified: true,
      triggeredExclusions: [],
      matchedSignalsCount: 3,
      discoverySourceCount: 1,
      crawlPagesCount: 3,
      contactsCount: 2,
      mxValid: true,
      estimatedTicketUsd: 10000,
      estimatedHeadcount: 45,
      annualSavingsUsd: 5000,
      annualSavingsInr: 420000,
      purposeCode: 'P0802',
      legalName: 'ACME CLOUD SOLUTIONS PRIVATE LIMITED',
      cin: 'U72900KA2021PTC123456',
      primaryEmail: 'hello@acmecloud.in',
      primaryPhone: '+91 98450 11111',
      summary: 'SaaS company',
      usedFallback: false,
      activeProvider: 'gemini',
      activeModel: 'gemini-3.5-flash-lite',
      modelNotice: '',
    },
    {
      leadId: 'L_BETA',
      ownerId: 'u1',
      scopeId: 'scope_1',
      lastRunId: 'run_1',
      domain: 'betapay.co',
      companyName: 'BetaPay Tech',
      city: 'Mumbai',
      country: 'India',
      pipelineStatus: 'AUDITED',
      qualificationTier: 'TIER_1_CLEAN',
      icpSegment: 'ICP-01',
      isExcluded: false,
      isQualified: true,
      triggeredExclusions: [],
      matchedSignalsCount: 2,
      discoverySourceCount: 1,
      crawlPagesCount: 2,
      contactsCount: 0,
      mxValid: true,
      estimatedTicketUsd: 0,
      estimatedHeadcount: 20,
      annualSavingsUsd: 0,
      annualSavingsInr: 0,
      purposeCode: '',
      legalName: '',
      cin: '',
      primaryEmail: 'sales@betapay.co',
      primaryPhone: '',
      summary: 'Fintech',
      usedFallback: false,
      activeProvider: 'gemini',
      activeModel: 'gemini-3.5-flash-lite',
      modelNotice: '',
    },
  ];

  const sampleContacts: LeadContactRecord[] = [
    {
      contactId: 'c1',
      leadId: 'L_ACME',
      ownerId: 'u1',
      scopeId: 'scope_1',
      runId: 'run_1',
      domain: 'acmecloud.in',
      companyName: 'Acme Cloud Pvt Ltd',
      fullName: 'Rohan Mehta',
      normalizedRole: 'Founder & CEO',
      rawTitle: 'CEO',
      din: '08123456',
      email: 'rohan@acmecloud.in',
      phone: '+91 98450 22222',
      emailConfidence: 'verified',
      mxValid: true,
      linkedinUrl: 'https://www.linkedin.com/in/rohan-mehta-acme/',
      sourceNote: 'Website',
    },
    {
      contactId: 'c2',
      leadId: 'L_ACME',
      ownerId: 'u1',
      scopeId: 'scope_1',
      runId: 'run_1',
      domain: 'www.acmecloud.in',
      companyName: 'Acme Cloud Pvt Ltd',
      fullName: 'Priya Nair',
      normalizedRole: 'VP Finance',
      rawTitle: 'VP Finance',
      din: '',
      email: 'priya@acmecloud.in',
      phone: '+91 98450 33333',
      emailConfidence: 'unverified',
      mxValid: true,
      linkedinUrl: 'https://www.linkedin.com/in/priya-nair/',
      sourceNote: 'Website',
    },
  ];

  const companyRows = buildCompanyContactRows(sampleLeads, sampleContacts, {
    includeLeadsWithoutContacts: false,
    includeLeadsWithDirectChannels: true,
  });
  assert.equal(companyRows.length, 2);

  const acme = companyRows.find((r) => r.companyKey === 'acmecloud.in');
  assert.ok(acme);
  assert.equal(acme.contactsCount, 2);
  assert.equal(acme.primaryContactName, 'Rohan Mehta');
  assert.equal(acme.primaryEmail, 'rohan@acmecloud.in');
  assert.deepEqual(acme.allEmails, ['rohan@acmecloud.in', 'priya@acmecloud.in', 'hello@acmecloud.in']);
  assert.deepEqual(acme.linkedinIds, ['in/rohan-mehta-acme', 'in/priya-nair']);

  const beta = companyRows.find((r) => r.companyKey === 'betapay.co');
  assert.ok(beta);
  assert.equal(beta.primaryEmail, 'sales@betapay.co');

  const buf = await buildExportWorkbook(sampleLeads, sampleContacts);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);

  assert.equal(wb.worksheets.length, 2);
  const sheet1 = wb.getWorksheet('Company_Contacts');
  const sheet2 = wb.getWorksheet('Contact_Details');
  assert.ok(sheet1);
  assert.ok(sheet2);
  // Header + 2 unique company rows on Sheet 1
  assert.equal(sheet1.rowCount, 3);
  assert.equal(sheet1.getRow(1).getCell(1).value, 'Company Key (Domain)');
  assert.equal(sheet1.getRow(2).getCell(1).value, 'acmecloud.in');
  // Header + 2 individual contact rows on Sheet 2, both keyed to acmecloud.in
  assert.equal(sheet2.rowCount, 3);
  assert.equal(sheet2.getRow(2).getCell(1).value, 'acmecloud.in');
  assert.equal(sheet2.getRow(3).getCell(1).value, 'acmecloud.in');
});

test('Competitor parser, normalization, merging, and evidence detection tag leads accurately', () => {
  const parsed = parseCompetitorEntry('Razorpay | razorpay.com');
  assert.ok(parsed);
  assert.equal(parsed.name, 'Razorpay');
  assert.equal(parsed.domain, 'razorpay.com');
  assert.equal(parsed.label, 'Razorpay | razorpay.com');

  const normalized = normalizeCompetitorsList([
    'Razorpay | https://www.razorpay.com/payments',
    'razorpay.com', // duplicate domain
    'Cashfree Payments',
    '  ',
  ]);
  assert.deepEqual(normalized, ['Razorpay | razorpay.com', 'Cashfree Payments']);

  const merged = mergeCompetitorTags(['Razorpay'], ['Razorpay', 'Cashfree Payments']);
  assert.deepEqual(merged, ['Razorpay', 'Cashfree Payments']);

  const detection = detectCompetitorMentionsInEvidence({
    competitors: ['Razorpay | razorpay.com', 'Stripe'],
    companyName: 'Acme Cloud Pvt Ltd',
    domain: 'acmecloud.in',
    pages: [
      {
        url: 'https://acmecloud.in/checkout',
        pageTitle: 'Checkout Partners',
        extractedTextClean: 'Our global billing stack is powered by Razorpay and supports international cards.',
      },
    ],
  });
  assert.ok(detection.matchedTags.includes('Razorpay'));
  assert.ok(!detection.matchedTags.includes('Stripe'));
  assert.ok(detection.evidence.toLowerCase().includes('razorpay'));
});

test('Tech logger captures run context, redacts secrets, filters logs, and observability workbook exports cleanly', async () => {
  clearTechLogs();
  runWithTechLogContext(
    { runId: 'run_obs_1', scopeId: 'scope_obs', domain: 'acme.in', actorEmail: 'admin@jfs.in' },
    () => {
      logTechEvent({
        level: 'info',
        subsystem: 'ai',
        provider: 'gemini',
        model: 'gemini-3.5-flash-lite',
        message: 'Gemini request with sk-proj-1234567890abcdefghijklmnop secret redacted',
        status: 200,
        durationMs: 412,
      });
      logTechEvent({
        level: 'warn',
        subsystem: 'crawler',
        targetUrl: 'https://acme.in/about',
        message: 'Robots check slow',
        status: 200,
        durationMs: 920,
      });
    },
  );

  const runFiltered = getTechLogs({ runId: 'run_obs_1' });
  assert.equal(runFiltered.logs.length, 2);
  const aiEntry = runFiltered.logs.find((l) => l.subsystem === 'ai');
  assert.ok(aiEntry);
  assert.ok(!aiEntry.message.includes('1234567890abcdefghijklmnop'));

  const obsBuf = await buildObservabilityWorkbook({
    techLogs: runFiltered.logs,
    versionChanges: [
      {
        changeId: 'ver_1',
        appVersion: '2.4.0',
        actorUid: 'u1',
        actorEmail: 'admin@jfs.in',
        actorRole: 'Super Admin',
        category: 'scope',
        action: 'update',
        targetId: 'scope_obs',
        targetName: 'Obs Scope',
        scopeId: 'scope_obs',
        summary: 'Added competitors Razorpay, Cashfree',
        beforeJson: '{}',
        afterJson: '{"competitors":["Razorpay"]}',
      },
    ],
    runs: [],
    scopes: [{ scopeId: 'scope_obs', name: 'Obs Scope' }],
  });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(obsBuf as unknown as ArrayBuffer);
  assert.ok(wb.getWorksheet('Technical_Calls_Log'));
  assert.ok(wb.getWorksheet('Version_Change_Audit'));
  assert.ok(wb.getWorksheet('Run_Observability_Summary'));
});

test('Server enrichment config resolves browser keys, supports disabling providers, and falls back to env', () => {
  const prevTiny = process.env.TINYFISH_API_KEY;
  const prevHunter = process.env.HUNTER_API_KEY;
  process.env.TINYFISH_API_KEY = 'tf_env_secret_1234';
  process.env.HUNTER_API_KEY = '';

  try {
    runWithServerEnrichmentConfig(
      {
        keys: {
          hunter: 'Bearer hunter_browser_key_5678',
          getleads: 'getleads_browser_key_9012',
        },
        disabled: ['tinyfish'],
      },
      () => {
        assert.equal(resolveServerEnrichmentKey('tinyfish'), '');
        assert.equal(resolveServerEnrichmentKey('hunter'), 'hunter_browser_key_5678');
        assert.equal(resolveServerEnrichmentKey('getleads'), 'getleads_browser_key_9012');
        assert.deepEqual(getServerEnrichmentIntegrationFlags(), {
          tinyfish: false,
          getleads: true,
          hunter: true,
        });
      },
    );

    assert.equal(resolveServerEnrichmentKey('tinyfish'), 'tf_env_secret_1234');
  } finally {
    if (prevTiny === undefined) delete process.env.TINYFISH_API_KEY;
    else process.env.TINYFISH_API_KEY = prevTiny;
    if (prevHunter === undefined) delete process.env.HUNTER_API_KEY;
    else process.env.HUNTER_API_KEY = prevHunter;
  }
});

test('selectRelevantCrossScopeSources silently reuses relevant enabled cross-scope directories and gates mismatches', () => {
  const baseScope: HarvestScopeRecord = {
    scopeId: 'scope_target',
    ownerId: 'uid_test',
    name: 'India Cloud & SaaS Product Engineering',
    description: 'B2B SaaS startups and cloud engineering consultancies in India',
    targetDomain: 'B2B SaaS, Cloud Engineering',
    entityLabel: 'Organization',
    templateKey: 'custom',
    defaultPurposeCode: '',
    targetAudiences: ['Businesses (B2B Companies)'],
    evaluatorPromptContext: 'Find SaaS startups and cloud product engineering agencies',
    enabledSources: [],
    aiMode: 'lite_hybrid',
    maxLeadsPerRun: 50,
    concurrency: 5,
    autoEnrichTier1And2: true,
    enableSearchGrounding: true,
    status: 'active',
  };

  const saasOriginScope: HarvestScopeRecord = {
    ...baseScope,
    scopeId: 'scope_origin_saas',
    name: 'Global SaaS & Tech Agencies',
    targetDomain: 'SaaS, Cloud Engineering',
    description: 'Global SaaS vendors and cloud agencies',
  };

  const fxOriginScope: HarvestScopeRecord = {
    ...baseScope,
    scopeId: 'scope_origin_fx',
    name: 'Cross-Border FX Export Tech',
    targetDomain: 'Cross-Border Payments, PA-CB',
    defaultPurposeCode: 'P0802',
    description: 'Exporters using RBI PA-CB cross-border settlement',
  };

  const personScope: HarvestScopeRecord = {
    ...baseScope,
    scopeId: 'scope_person',
    name: 'Indian Independent SaaS Creators & Individual Consultants',
    entityLabel: 'Individual',
    targetAudiences: ['Individuals / Consumers (B2C)'],
    description: 'Individual SaaS founders and independent practitioners only',
  };

  const customSourceDefaults = {
    ownerId: 'uid_test',
    jsonArrayPath: '',
    jsonWebsiteField: '',
    jsonNameField: '',
    jsonCityField: '',
    cssLinkSelector: '',
    manualListText: '',
  };

  const customSources: CustomSourceRecord[] = [
    {
      ...customSourceDefaults,
      sourceId: 'src_own_disabled',
      scopeId: 'scope_target',
      name: 'Already Configured Cloud List',
      endpointUrl: 'https://cloud-partners.example.com/members',
      accessPattern: 'SSR_HTML',
      enabled: false,
    },
    {
      ...customSourceDefaults,
      sourceId: 'src_dup_in_other',
      scopeId: 'scope_origin_saas',
      name: 'Duplicate Cloud Directory',
      endpointUrl: 'https://cloud-partners.example.com/members/',
      accessPattern: 'SSR_HTML',
      enabled: true,
    },
    {
      ...customSourceDefaults,
      sourceId: 'src_relevant_saas',
      scopeId: 'scope_origin_saas',
      name: 'NASSCOM SaaS Product Directory',
      endpointUrl: 'https://saas-directory.example.org/cloud-engineering',
      accessPattern: 'SSR_HTML',
      enabled: true,
    },
    {
      ...customSourceDefaults,
      sourceId: 'src_manual_list',
      scopeId: 'scope_origin_saas',
      name: 'Manual SaaS Accounts Seed',
      endpointUrl: 'https://manual-saas.example.org/list',
      accessPattern: 'MANUAL_LIST',
      enabled: true,
    },
    {
      ...customSourceDefaults,
      sourceId: 'src_rbi_pacb',
      scopeId: 'scope_origin_fx',
      name: 'RBI PA-CB Authorized Forex Aggregators',
      endpointUrl: 'https://rbi-pacb.example.in/forex',
      accessPattern: 'SSR_HTML',
      enabled: true,
    },
  ];

  const b2bResult = selectRelevantCrossScopeSources({
    targetScope: baseScope,
    allScopes: [baseScope, saasOriginScope, fxOriginScope, personScope],
    allCustomSources: customSources,
  });

  assert.equal(b2bResult.sources.length, 1);
  assert.equal(b2bResult.sources[0].sourceId, 'src_relevant_saas');
  assert.equal(b2bResult.sources[0].scopeId, 'scope_target');
  assert.ok(b2bResult.matches[0].matchedKeywords.includes('saas'));

  // Person-only scopes must NOT silently inherit B2B organization directories
  const personResult = selectRelevantCrossScopeSources({
    targetScope: personScope,
    allScopes: [baseScope, saasOriginScope, fxOriginScope, personScope],
    allCustomSources: customSources,
  });
  assert.equal(personResult.sources.length, 0);
});

test('normalizeScopeBlueprint hydrates catalog MCP suggestions, blocks unsafe custom MCP URLs, and backfills per targeting mode', () => {
  const modelMeta = {
    usedFallback: false,
    primaryModel: 'gemini-2.5-flash',
    activeProvider: 'gemini' as const,
    activeModel: 'gemini-2.5-flash',
    triggerReason: '',
    keyStatusNotice: '',
    transparencySummary: 'Primary Gemini model executed cleanly.',
  };

  // 1. B2B scope with mixed valid catalog, custom HTTPS, and invalid SSRF localhost MCP proposals
  const b2bBlueprint = normalizeScopeBlueprint({
    prompt: 'Find Indian B2B SaaS companies with decision-maker emails and MCA compliance checks',
    raw: {
      name: 'Indian B2B SaaS Companies',
      description: 'B2B SaaS startups in India selling enterprise software',
      targetDomain: 'B2B SaaS',
      targetAudiences: ['Businesses (B2B Companies)'],
      evaluatorPromptContext: 'Qualify Indian B2B SaaS companies and find leadership emails.',
      suggestedMcpConnectors: [
        {
          catalogId: 'mcp_hunter',
          name: 'Hunter',
          reason: 'Verify founder and sales leadership emails',
          autoRunOnEnrich: true,
        },
        {
          catalogId: '',
          name: 'SaaS Signals MCP',
          provider: 'SignalHub',
          endpointUrl: 'https://mcp.signalhub.example.com/sse',
          transport: 'sse',
          authType: 'bearer',
          perspective: 'lead_enrichment',
          reason: 'Custom public MCP for SaaS hiring and tech-stack signals',
        },
        {
          catalogId: '',
          name: 'Blocked Localhost MCP',
          endpointUrl: 'http://127.0.0.1:9000/mcp',
          reason: 'Should be stripped by SSRF guard',
        },
      ],
    },
    modelMeta,
  });

  const b2bSuggestions = b2bBlueprint.suggestedMcpConnectors || [];
  assert.ok(b2bSuggestions.some((m) => m.catalogId === 'mcp_hunter' && m.isCustom === false));
  assert.ok(
    b2bSuggestions.some(
      (m) =>
        m.name === 'SaaS Signals MCP' &&
        m.isCustom === true &&
        m.endpointUrl === 'https://mcp.signalhub.example.com/sse',
    ),
  );
  assert.ok(!b2bSuggestions.some((m) => m.name === 'Blocked Localhost MCP'));

  // 2. Person-only scope with empty AI MCP list should backfill deterministically & omit corporate registry/billing MCPs
  const personBlueprint = normalizeScopeBlueprint({
    prompt: 'Find independent individual retail investors and hobbyists in India',
    raw: {
      name: 'Individual Retail Investors India',
      description: 'Individual consumers and retail traders only',
      targetDomain: 'Consumer Finance, Retail Investors',
      entityLabel: 'Individual',
      targetAudiences: ['Individuals / Consumers (B2C)'],
      evaluatorPromptContext: 'Target individuals and retail consumers only, no B2B companies.',
      suggestedMcpConnectors: [
        { catalogId: 'mcp_mca_compliance', name: 'MCA Compliance', reason: 'Should be filtered out' },
        { catalogId: 'mcp_stripe', name: 'Stripe', reason: 'Should be filtered out' },
      ],
    },
    modelMeta,
  });

  const personSuggestions = personBlueprint.suggestedMcpConnectors || [];
  assert.ok(personSuggestions.length >= 2, 'Deterministic backfill should still suggest relevant B2C MCPs');
  assert.ok(
    !personSuggestions.some(
      (m) =>
        m.catalogId === 'mcp_mca_compliance' ||
        m.catalogId === 'mcp_razorpay' ||
        m.catalogId === 'mcp_stripe',
    ),
  );
});

test('Anti-bounce email hygiene drops placeholders, third-party SaaS/directory traps, ungrounded AI guesses, no-MX domains, and never fabricates contact@ or first.last@', async () => {
  // 1. High-bounce / placeholder / SaaS platform emails stripped by extractEmails & isLikelyBounceOrNoiseEmail
  assert.equal(isLikelyBounceOrNoiseEmail('john.doe@acmedigital.in'), true);
  assert.equal(isLikelyBounceOrNoiseEmail('test@acmedigital.in'), true);
  assert.equal(isLikelyBounceOrNoiseEmail('123@users.noreply.github.com'), true);
  assert.equal(isLikelyBounceOrNoiseEmail('support@tofler.in'), true);
  assert.equal(isLikelyBounceOrNoiseEmail('temp@mailinator.com'), true);
  assert.equal(isLikelyBounceOrNoiseEmail('rohan@acmedigital.in'), false);

  const cleaned = extractEmails(
    'Reach rohan@acmedigital.in or hello@acmedigital.in. Ignore test@acmedigital.in, support@shopify.com, noreply@acmedigital.in, john.doe@acmedigital.in, dev@sentry.io',
  );
  assert.deepEqual(cleaned, ['rohan@acmedigital.in', 'hello@acmedigital.in']);

  // 2. verifyAndRankLeadEmails rejects ungrounded AI guesses, off-domain forum snippets, and dead-MX email domains
  const verified = await verifyAndRankLeadEmails({
    leadDomain: 'acmedigital.in',
    siteMailtoEmails: ['rohan@acmedigital.in'],
    siteTextEmails: ['privacy@acmedigital.in', 'hello@acmedigital.in'],
    forumEmails: ['info@unrelatedagency.com', 'founders@acmedigital.in'],
    waybackEmails: ['oldemployee@acmedigital.in'],
    aiEmails: ['ceo@acmedigital.in', 'rohan.kulkarni@acmedigital.in'], // ungrounded AI guesses
    hasSearchGrounding: false,
    mcaEmail: 'ca.firm@deadmxdomain.in',
    skipSmtpProbe: true,
    mxLookup: async (dom: string) => {
      if (dom === 'deadmxdomain.in') return { mxValid: false, mxHosts: [] };
      return { mxValid: true, mxHosts: ['aspmx.l.google.com'] };
    },
  });

  // Ungrounded AI emails and off-domain/dead-MX emails must not survive
  assert.ok(!verified.companyEmails.includes('ceo@acmedigital.in'));
  assert.ok(!verified.companyEmails.includes('rohan.kulkarni@acmedigital.in'));
  assert.ok(!verified.companyEmails.includes('info@unrelatedagency.com'));
  assert.ok(!verified.companyEmails.includes('ca.firm@deadmxdomain.in'));

  // Official site mailto: / domain emails outrank compliance & wayback archives
  assert.equal(verified.companyEmails[0], 'rohan@acmedigital.in');
  assert.equal(verified.byEmail.get('rohan@acmedigital.in')?.confidence, 'verified');
  assert.equal(verified.byEmail.get('founders@acmedigital.in')?.confidence, 'unverified');
  assert.equal(verified.byEmail.get('oldemployee@acmedigital.in')?.confidence, 'unverified');

  // 3. ensureMinimumQualifiedContacts NEVER fabricates contact@domain or first.last@domain when no email was observed
  const noEmailContacts = ensureMinimumQualifiedContacts({
    companyName: 'Zero Email Corp',
    domain: 'zeroemailcorp.in',
    mxValid: true,
    existingContacts: [],
    fallbackPeople: [
      {
        fullName: 'Ananya Verma',
        rawTitle: 'Chief Financial Officer',
        phone: '+91 98201 55667',
        linkedinUrl: 'https://www.linkedin.com/in/ananya-verma-cfo',
      },
    ],
    companyEmails: [],
    companyPhones: ['+91 98201 55667'],
    contactPageUrl: 'https://zeroemailcorp.in/contact-us',
  });
  assert.equal(noEmailContacts.length, 1);
  assert.equal(noEmailContacts[0].email, '');
  assert.equal(noEmailContacts[0].emailConfidence, 'no_match');
  assert.equal(noEmailContacts[0].phone, '+91 98201 55667');

  const noEmailDesk = ensureMinimumQualifiedContacts({
    companyName: 'Form Only Labs',
    domain: 'formonlylabs.in',
    mxValid: true,
    existingContacts: [],
    fallbackPeople: [],
    companyEmails: [],
    companyPhones: [],
    contactPageUrl: 'https://formonlylabs.in/contact',
  });
  assert.equal(noEmailDesk.length, 1);
  assert.equal(noEmailDesk[0].email, '');
  assert.equal(noEmailDesk[0].emailConfidence, 'no_match');
});

const makeTestScope = (overrides: Partial<HarvestScopeRecord> = {}): HarvestScopeRecord => ({
  scopeId: 'scope_test_bg',
  ownerId: 'user_1',
  name: 'BG Test Scope',
  status: 'active',
  aiMode: 'lite_hybrid',
  templateKey: 'custom',
  targetDomain: 'B2B SaaS',
  entityLabel: 'Company',
  defaultPurposeCode: 'P0802',
  evaluatorPromptContext: 'Indian B2B SaaS',
  description: 'Test background resume',
  maxLeadsPerRun: 25,
  dailyEmailTarget: 50,
  concurrency: 1,
  enabledSources: [],
  enableSearchGrounding: false,
  autoEnrichTier1And2: true,
  ...overrides,
});

const makeTestEnrichment = (domain: string, companyName: string) => ({
  legalName: `${companyName} Pvt Ltd`,
  cin: 'U72900KA2020PTC123456',
  entityType: 'Pvt Ltd' as const,
  llpin: '',
  gstin: '',
  pan: '',
  rocState: 'Karnataka',
  incorporationDate: '2020-01-15',
  paidUpCapital: '₹5,00,000',
  companyStatus: 'Active',
  companyClass: 'Private',
  authorisedCapitalInr: 1000000,
  paidUpCapitalInr: 500000,
  registeredAddress: 'Bengaluru, Karnataka',
  state: 'Karnataka',
  nicCode: '62013',
  industry: 'Software',
  mcaEmail: `compliance@${domain}`,
  mcaConfidence: 'HIGH' as const,
  statusFlagged: false,
  legalNameSourceUrl: `https://${domain}/terms`,
  cinSourceUrl: `https://${domain}/terms`,
  mcaNotes: 'Verified',
  mcaReport: {
    lead_name: companyName,
    website: `https://${domain}`,
    legal_name: `${companyName} Pvt Ltd`,
    entity_type: 'Pvt Ltd' as const,
    cin: 'U72900KA2020PTC123456',
    llpin: '',
    gstin: '',
    pan: '',
    company_status: 'Active',
    incorporation_date: '2020-01-15',
    roc: 'RoC-Bangalore',
    company_class: 'Private',
    authorised_capital_inr: 1000000,
    paid_up_capital_inr: 500000,
    registered_address: 'Bengaluru, Karnataka',
    state: 'Karnataka',
    nic_code: '62013',
    industry: 'Software',
    mca_email: `compliance@${domain}`,
    directors: [],
    confidence: 'HIGH' as const,
    candidates: [],
    sources: { legal_name: `https://${domain}/terms`, cin: `https://${domain}/terms` },
    notes: 'Verified',
  },
  annualTurnover: 'INR 10 Cr',
  turnoverSource: 'Website',
  companyEmails: [`hello@${domain}`],
  companyPhones: ['+91 98201 12345'],
  forumSources: ['Website'],
  purposeCode: 'P0802',
  invoiceCountPerMonth: 10,
  avgInvoiceUsd: 1000,
  monthlyVolumeUsd: 10000,
  legacyBankMonthlyCostUsd: 300,
  jpslMonthlyCostUsd: 100,
  annualSavingsUsd: 2400,
  annualSavingsInr: 200000,
  pitchSummary: 'Qualified B2B prospect',
  sourceUrls: [`https://${domain}/contact`],
  contacts: [
    {
      fullName: 'Asha Rao',
      rawTitle: 'CEO',
      normalizedRole: 'Founder / Co-Founder',
      din: '',
      email: `asha@${domain}`,
      emailConfidence: 'verified' as const,
      mxValid: true,
      phone: '+91 98201 12345',
      linkedinUrl: '',
      sourceNote: 'Website',
    },
  ],
  modelMeta: {
    usedFallback: false,
    primaryModel: 'gemini-3.5-flash-lite',
    activeProvider: 'gemini' as const,
    activeModel: 'gemini-3.5-flash-lite',
    triggerReason: '',
    keyStatusNotice: '',
    transparencySummary: 'Mock Model',
  },
});

test('BackgroundJobManager pauses during Stage 1 and resumes strictly from remaining source without duplicating completed work', async () => {
  const jobsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-bg-stage1-'));
  try {
    const discoverCalls: string[] = [];
    const crawledDomains: string[] = [];
    let manager!: BackgroundJobManager;

    const fakeModelMeta = {
      usedFallback: false,
      primaryModel: 'gemini-3.5-flash-lite',
      activeProvider: 'gemini' as const,
      activeModel: 'gemini-3.5-flash-lite',
      triggerReason: '',
      keyStatusNotice: '',
      transparencySummary: 'Mock Model',
    };

    const scope = makeTestScope({
      scopeId: 'scope_test_bg',
      ownerId: 'user_1',
      name: 'BG Test Scope',
    });

    const baseCustomSources: CustomSourceRecord[] = [
      {
        sourceId: 'src_1',
        ownerId: 'user_1',
        scopeId: 'scope_test_bg',
        name: 'Custom Source 1',
        accessPattern: 'JSON_API',
        endpointUrl: 'https://example.org/s1',
        jsonArrayPath: '',
        jsonWebsiteField: '',
        jsonNameField: '',
        jsonCityField: '',
        cssLinkSelector: '',
        manualListText: '',
        enabled: true,
      },
      {
        sourceId: 'src_2',
        ownerId: 'user_1',
        scopeId: 'scope_test_bg',
        name: 'Custom Source 2',
        accessPattern: 'JSON_API',
        endpointUrl: 'https://example.org/s2',
        jsonArrayPath: '',
        jsonWebsiteField: '',
        jsonNameField: '',
        jsonCityField: '',
        cssLinkSelector: '',
        manualListText: '',
        enabled: true,
      },
      {
        sourceId: 'src_3',
        ownerId: 'user_1',
        scopeId: 'scope_test_bg',
        name: 'Custom Source 3',
        accessPattern: 'JSON_API',
        endpointUrl: 'https://example.org/s3',
        jsonArrayPath: '',
        jsonWebsiteField: '',
        jsonNameField: '',
        jsonCityField: '',
        cssLinkSelector: '',
        manualListText: '',
        enabled: true,
      },
    ];

    let stopPromise: Promise<unknown> | null = null;
    manager = new BackgroundJobManager({
      jobsDir,
      executors: {
        discover: async (opts) => {
          const ids = (opts.customSources || []).map((s) => s.sourceId).join(',');
          discoverCalls.push(ids);
          if (ids.includes('src_1')) {
            return {
              candidates: [
                {
                  leadId: generateLeadId('one.in'),
                  companyName: 'One In',
                  domain: 'one.in',
                  city: 'Mumbai',
                  country: 'India',
                  sourceId: 'src_1',
                  sourceName: 'Custom Source 1',
                  sourceCategory: 'Custom',
                  sourceUrl: 'https://example.org/s1',
                  rawCardPayload: '',
                },
              ],
              sourceStats: [
                {
                  sourceId: 'src_1',
                  sourceName: 'Custom Source 1',
                  accessPattern: 'JSON_API',
                  outcome: 'WORKED',
                  discoveredCount: 1,
                  errorReason: '',
                },
              ],
              excludedSkippedCount: 0,
              errors: [],
              mandatorySourcesCount: 1,
            };
          }
          if (ids === 'src_3' && !stopPromise) {
            stopPromise = manager.stopJob('run_stage1_pause_test');
            await new Promise((r) => setTimeout(r, 25));
          }
          return {
            candidates: [
              {
                leadId: generateLeadId('three.in'),
                companyName: 'Three In',
                domain: 'three.in',
                city: 'Pune',
                country: 'India',
                sourceId: 'src_3',
                sourceName: 'Custom Source 3',
                sourceCategory: 'Custom',
                sourceUrl: 'https://example.org/s3',
                rawCardPayload: '',
              },
            ],
            sourceStats: [
              {
                sourceId: 'src_3',
                sourceName: 'Custom Source 3',
                accessPattern: 'JSON_API',
                outcome: 'WORKED',
                discoveredCount: 1,
                errorReason: '',
              },
            ],
            excludedSkippedCount: 0,
            errors: [],
            mandatorySourcesCount: 1,
          };
        },
        discoverCompetitors: async () => ({ candidates: [], sourceStats: [] }),
        crawl: async (domain) => {
          crawledDomains.push(domain);
          return {
            domain,
            mxHosts: ['aspmx.l.google.com'],
            pages: [
              {
                url: `https://${domain}/`,
                subpath: '/',
                httpStatus: 200,
                sha256Hash: 'hash',
                pageTitle: domain,
                extractedTextClean: 'B2B SaaS India',
                emails: [`hello@${domain}`],
                phones: [],
                currencies: ['INR'],
                techStack: [],
                legalMentions: [],
              },
            ],
            mxValid: true,
            supplementUsed: false,
            modelMeta: fakeModelMeta,
          };
        },
        evaluate: async (opts) => ({
          icpSegment: 'ICP-01',
          isExcluded: false,
          g1Pass: true,
          g2Pass: true,
          g3Pass: true,
          g4Pass: true,
          g5Pass: true,
          g6Pass: true,
          g7Pass: true,
          triggeredExclusions: [],
          matchedSignals: ['S1'],
          citations: [`https://${opts.domain}/`],
          evaluationLayer: 'deterministic_prescreen',
          estimatedTicketUsd: 1000,
          estimatedHeadcount: 20,
          isQualified: true,
          qualificationTier: 'TIER_1_CLEAN',
          rationale: 'Qualified',
          modelMeta: fakeModelMeta,
        }),
        enrich: async (opts) => makeTestEnrichment(opts.domain, opts.companyName),
      },
    });

    const runId = 'run_stage1_pause_test';
    manager.startJob({
      runId,
      ownerId: 'user_1',
      scope,
      activeRules: [],
      customSources: baseCustomSources,
      mcpConnectors: [],
      modelPolicy: {
        defaultSystemModel: 'gemini-3.5-flash-lite',
        fallbackEnabled: false,
        fallbackProvider: 'gemini',
        fallbackModel: 'gemini-4-hydrogen',
      },
      triggerMode: 'daily_batch',
      stageMode: 'full_pipeline',
    });

    await manager.waitForJobCompletion(runId);
    if (stopPromise) await stopPromise;

    const pausedSnap = manager.getJobSnapshot(runId);
    assert.ok(pausedSnap);
    assert.equal(pausedSnap.job.status, 'aborted');
    assert.equal(pausedSnap.job.resumable, true);
    assert.equal(crawledDomains.length, 0, 'Must pause before Stage 2 runs');
    assert.deepEqual(discoverCalls, ['src_1,src_2', 'src_3']);

    // Resume: must NOT re-run src_1 or src_2, only src_3 (plus downstream Stages 2-4)
    manager.resumeJob(runId);
    await manager.waitForJobCompletion(runId);

    const finishedSnap = manager.getJobSnapshot(runId);
    assert.ok(finishedSnap);
    assert.equal(finishedSnap.job.status, 'completed');
    assert.equal(discoverCalls.filter((d) => d === 'src_1,src_2').length, 1, 'Chunk 1 must run only once');
    assert.ok(crawledDomains.includes('one.in'));
    assert.ok(crawledDomains.includes('three.in'));
  } finally {
    fs.rmSync(jobsDir, { recursive: true, force: true });
  }
});

test('BackgroundJobManager pauses mid-lead after Stage 2 and resumes from Stage 3 while skipping completed leads', async () => {
  const jobsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-bg-midlead-'));
  try {
    const crawlCounts: Record<string, number> = {};
    const completedEvaluateCounts: Record<string, number> = {};
    const enrichCounts: Record<string, number> = {};
    let manager!: BackgroundJobManager;
    let triggeredPauseOnBeta = false;

    const fakeModelMeta = {
      usedFallback: false,
      primaryModel: 'gemini-3.5-flash-lite',
      activeProvider: 'gemini' as const,
      activeModel: 'gemini-3.5-flash-lite',
      triggerReason: '',
      keyStatusNotice: '',
      transparencySummary: 'Mock Model',
    };

    manager = new BackgroundJobManager({
      jobsDir,
      executors: {
        crawl: async (domain) => {
          crawlCounts[domain] = (crawlCounts[domain] || 0) + 1;
          return {
            domain,
            mxHosts: ['aspmx.l.google.com'],
            pages: [
              {
                url: `https://${domain}/`,
                subpath: '/',
                httpStatus: 200,
                sha256Hash: 'hash',
                pageTitle: domain,
                extractedTextClean: 'Agency India',
                emails: [`team@${domain}`],
                phones: [],
                currencies: ['USD'],
                techStack: [],
                legalMentions: [],
              },
            ],
            mxValid: true,
            supplementUsed: false,
            modelMeta: fakeModelMeta,
          };
        },
        evaluate: async (opts) => {
          let wasAbortedAttempt = false;
          if (opts.domain === 'beta.in' && !triggeredPauseOnBeta) {
            triggeredPauseOnBeta = true;
            wasAbortedAttempt = true;
            void manager.stopJob('run_midlead_pause');
            await new Promise((r) => setTimeout(r, 30));
          }
          if (!wasAbortedAttempt) {
            completedEvaluateCounts[opts.domain] = (completedEvaluateCounts[opts.domain] || 0) + 1;
          }
          return {
            icpSegment: 'ICP-01',
            isExcluded: false,
            g1Pass: true,
            g2Pass: true,
            g3Pass: true,
            g4Pass: true,
            g5Pass: true,
            g6Pass: true,
            g7Pass: true,
            triggeredExclusions: [],
            matchedSignals: ['S1'],
            citations: [`https://${opts.domain}/`],
            evaluationLayer: 'deterministic_prescreen',
            estimatedTicketUsd: 1000,
            estimatedHeadcount: 15,
            isQualified: true,
            qualificationTier: 'TIER_1_CLEAN',
            rationale: 'Qualified',
            modelMeta: fakeModelMeta,
          };
        },
        enrich: async (opts) => {
          enrichCounts[opts.domain] = (enrichCounts[opts.domain] || 0) + 1;
          return makeTestEnrichment(opts.domain, opts.companyName);
        },
      },
    });

    const scope = makeTestScope({
      scopeId: 'scope_midlead',
      ownerId: 'user_1',
      name: 'Mid-Lead Scope',
    });

    const runId = 'run_midlead_pause';
    manager.startJob({
      runId,
      ownerId: 'user_1',
      scope,
      activeRules: [],
      customSources: [],
      mcpConnectors: [],
      modelPolicy: {
        defaultSystemModel: 'gemini-3.5-flash-lite',
        fallbackEnabled: false,
        fallbackProvider: 'gemini',
        fallbackModel: 'gemini-4-hydrogen',
      },
      triggerMode: 'uploaded_stage2',
      stageMode: 'from_stage_2_to_4',
      initialItems: [
        {
          candidate: {
            leadId: generateLeadId('alpha.in'),
            companyName: 'Alpha In',
            domain: 'alpha.in',
            city: 'Bengaluru',
            country: 'India',
            sourceId: 'upload',
            sourceName: 'Upload',
            sourceCategory: 'Upload',
            sourceUrl: 'https://alpha.in',
            rawCardPayload: '',
          },
        },
        {
          candidate: {
            leadId: generateLeadId('beta.in'),
            companyName: 'Beta In',
            domain: 'beta.in',
            city: 'Delhi',
            country: 'India',
            sourceId: 'upload',
            sourceName: 'Upload',
            sourceCategory: 'Upload',
            sourceUrl: 'https://beta.in',
            rawCardPayload: '',
          },
        },
      ],
    });

    await manager.waitForJobCompletion(runId);

    const paused = manager.getJobSnapshot(runId);
    assert.ok(paused);
    assert.equal(paused.job.status, 'aborted');
    assert.equal(paused.job.processedCandidates, 1, 'Alpha must already be checkpointed complete');
    assert.equal(crawlCounts['alpha.in'], 1);
    assert.equal(crawlCounts['beta.in'], 1);
    assert.equal(enrichCounts['alpha.in'], 1);
    assert.equal(enrichCounts['beta.in'] || 0, 0);

    // Resume: must NOT re-crawl alpha or beta, and must run Stage 3 + Stage 4 ONLY for beta
    manager.resumeJob(runId);
    await manager.waitForJobCompletion(runId);

    const completed = manager.getJobSnapshot(runId);
    assert.ok(completed);
    assert.equal(completed.job.status, 'completed');
    assert.equal(completed.job.processedCandidates, 2);
    assert.equal(crawlCounts['alpha.in'], 1, 'Completed alpha.in must never be re-crawled');
    assert.equal(crawlCounts['beta.in'], 1, 'Beta Stage 2 was already saved and must not re-run');
    assert.equal(completedEvaluateCounts['alpha.in'], 1, 'Completed alpha.in must never be re-evaluated');
    assert.equal(completedEvaluateCounts['beta.in'], 1, 'Beta finishes Stage 3 cleanly on resume');
    assert.equal(enrichCounts['alpha.in'], 1, 'Completed alpha.in must never be re-enriched');
    assert.equal(enrichCounts['beta.in'], 1, 'Beta finishes Stage 4 cleanly');
  } finally {
    fs.rmSync(jobsDir, { recursive: true, force: true });
  }
});

test('BackgroundJobManager recovers interrupted jobs on startup reload and never persists secrets to disk', async () => {
  const jobsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jv-bg-recovery-'));
  try {
    let manager1!: BackgroundJobManager;
    const runId = 'run_secret_recovery';
    const leadId = generateLeadId('secretcheck.in');

    manager1 = new BackgroundJobManager({
      jobsDir,
      executors: {
        enrich: async (opts) => {
          await new Promise((r) => setTimeout(r, 40));
          return makeTestEnrichment(opts.domain, opts.companyName);
        },
      },
    });

    const scope = makeTestScope({
      scopeId: 'scope_sec',
      ownerId: 'user_secret',
      name: 'Secret Test',
    });

    manager1.startJob(
      {
        runId,
        ownerId: 'user_secret',
        jobType: 'enrich_pending_batch',
        scope,
        activeRules: [],
        customSources: [],
        mcpConnectors: [],
        modelPolicy: {
          defaultSystemModel: 'gemini-3.5-flash-lite',
          fallbackEnabled: true,
          fallbackProvider: 'claude',
          fallbackModel: 'claude-sonnet-4',
        },
        triggerMode: 'stage_run',
        stageMode: 'stage_4_enrich',
        initialItems: [
          {
            candidate: {
              leadId,
              companyName: 'SecretCheck',
              domain: 'secretcheck.in',
              city: 'Mumbai',
              country: 'India',
              sourceId: 'upload',
              sourceName: 'Upload',
              sourceCategory: 'Upload',
              sourceUrl: 'https://secretcheck.in',
              rawCardPayload: '',
            },
            existingLead: {
              leadId,
              ownerId: 'user_secret',
              scopeId: 'scope_sec',
              lastRunId: 'prev_run',
              domain: 'secretcheck.in',
              companyName: 'SecretCheck',
              city: 'Mumbai',
              country: 'India',
              pipelineStatus: 'AUDITED',
              qualificationTier: 'TIER_1_CLEAN',
              icpSegment: 'ICP-01',
              isExcluded: false,
              isQualified: true,
              triggeredExclusions: [],
              matchedSignalsCount: 1,
              discoverySourceCount: 1,
              crawlPagesCount: 1,
              contactsCount: 0,
              mxValid: true,
              estimatedTicketUsd: 1000,
              estimatedHeadcount: 15,
              annualSavingsUsd: 0,
              annualSavingsInr: 0,
              purposeCode: 'P0802',
              legalName: '',
              cin: '',
              summary: '',
              usedFallback: false,
              activeProvider: '',
              activeModel: '',
              modelNotice: '',
            },
            storedPages: [
              {
                url: 'https://secretcheck.in/',
                subpath: '/',
                httpStatus: 200,
                sha256Hash: 'hash',
                pageTitle: 'SecretCheck',
                extractedTextClean: 'SaaS India',
                emails: ['hi@secretcheck.in'],
                phones: [],
                currencies: ['INR'],
                techStack: [],
                legalMentions: [],
              },
            ],
          },
        ],
      },
      {
        primaryApiKey: 'AQ.SuperSecretGeminiKey987654',
        fallbackApiKey: 'sk-ant-api03-SuperSecretClaude1234',
        enrichmentKeys: { hunter: 'hunter-secret-xyz-111' },
        mcpAuthTokens: { mcp_1: 'mcp-secret-token-222' },
      },
    );

    await manager1.stopJob(runId);

    const diskPath = path.join(jobsDir, `${runId}.json`);
    assert.ok(fs.existsSync(diskPath));
    const diskText = fs.readFileSync(diskPath, 'utf8');
    assert.ok(!diskText.includes('SuperSecretGeminiKey987654'));
    assert.ok(!diskText.includes('SuperSecretClaude1234'));
    assert.ok(!diskText.includes('hunter-secret-xyz-111'));
    assert.ok(!diskText.includes('mcp-secret-token-222'));

    // Simulate abrupt server restart while job was still flagged running
    const parsed = JSON.parse(diskText);
    parsed.running = true;
    parsed.status = 'running';
    fs.writeFileSync(diskPath, JSON.stringify(parsed), 'utf8');

    const manager2 = new BackgroundJobManager({
      jobsDir,
      executors: manager1['executors'],
    });
    const recovered = manager2.getJobSnapshot(runId);
    assert.ok(recovered);
    assert.equal(recovered.job.running, false);
    assert.equal(recovered.job.status, 'aborted');
    assert.equal(recovered.job.resumable, true);

    manager2.resumeJob(runId, { primaryApiKey: 'AQ.RefreshedInRamOnly' });
    await manager2.waitForJobCompletion(runId);
    const done = manager2.getJobSnapshot(runId);
    assert.ok(done);
    assert.equal(done.job.status, 'completed');

    // ackSync prunes synced deltas once job is finished
    const maxSeq = Math.max(0, ...done.deltas.map((d) => d.seq));
    const acked = manager2.ackSync(runId, maxSeq);
    assert.ok(acked);
    const afterAck = manager2.getJobSnapshot(runId);
    assert.equal(afterAck?.deltas.length, 0);
    assert.equal(manager2.dismissJob(runId), true);
  } finally {
    fs.rmSync(jobsDir, { recursive: true, force: true });
  }
});






