import ExcelJS from 'exceljs';
import {
  buildCompanyContactRows,
  extractLinkedInPersonalId,
  normalizeCompanyKey,
} from '../src/shared/companyContacts.ts';
import type {
  AppVersionChangeRecord,
  LeadContactRecord,
  LeadMasterRecord,
  PipelineRunRecord,
  TechLogEntry,
} from '../src/shared/types.ts';

export async function buildExportWorkbook(
  leads: LeadMasterRecord[],
  contacts: LeadContactRecord[],
  scopes: Array<{ scopeId: string; name: string }> = [],
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Jio Vantage';
  workbook.created = new Date();

  const scopeNameById = new Map<string, string>();
  for (const s of scopes || []) {
    if (s?.scopeId && s?.name) scopeNameById.set(s.scopeId, s.name);
  }

  const companyRows = buildCompanyContactRows(leads || [], contacts || [], {
    includeLeadsWithoutContacts: true,
    includeLeadsWithDirectChannels: true,
  });

  // Sheet 1: Company_Contacts (Primary sheet — strictly 1 row per Company keyed by Company Key / Domain)
  const companySheet = workbook.addWorksheet('Company_Contacts');
  companySheet.columns = [
    { header: 'Company Key (Domain)', key: 'companyKey', width: 26 },
    { header: 'Company Name', key: 'companyName', width: 30 },
    { header: 'Scope Name', key: 'scopeName', width: 28 },
    { header: 'Lead ID', key: 'leadId', width: 24 },
    { header: 'Domain', key: 'domain', width: 24 },
    { header: 'City', key: 'city', width: 16 },
    { header: 'Country', key: 'country', width: 12 },
    { header: 'Qualification Tier', key: 'qualificationTier', width: 18 },
    { header: 'ICP Segment', key: 'icpSegment', width: 16 },
    { header: 'Status', key: 'pipelineStatus', width: 14 },
    { header: 'Qualified', key: 'isQualified', width: 11 },
    { header: 'Working With Competitors', key: 'competitorTags', width: 28 },
    { header: 'Competitor Evidence', key: 'competitorEvidence', width: 42 },
    { header: 'Contacts Count', key: 'contactsCount', width: 14 },
    { header: 'Primary Contact Name', key: 'primaryContactName', width: 24 },
    { header: 'Primary Contact Role', key: 'primaryContactRole', width: 22 },
    { header: 'All Contacts (Name & Role)', key: 'allContactsSummary', width: 40 },
    { header: 'Primary Email', key: 'primaryEmail', width: 30 },
    { header: 'All Emails', key: 'allEmails', width: 38 },
    { header: 'Best Email Status', key: 'bestEmailConfidence', width: 18 },
    { header: 'MX Valid', key: 'mxValid', width: 10 },
    { header: 'Primary Phone / Mobile', key: 'primaryPhone', width: 20 },
    { header: 'All Phones / Mobiles', key: 'allPhones', width: 28 },
    { header: 'LinkedIn IDs', key: 'linkedinIds', width: 26 },
    { header: 'LinkedIn / Contact URLs', key: 'linkedinUrls', width: 40 },
    { header: 'Director DINs', key: 'dins', width: 18 },
    { header: 'Legal Entity', key: 'legalName', width: 30 },
    { header: 'Entity Type', key: 'entityType', width: 20 },
    { header: 'CIN', key: 'cin', width: 24 },
    { header: 'LLPIN', key: 'llpin', width: 14 },
    { header: 'GSTIN', key: 'gstin', width: 18 },
    { header: 'PAN', key: 'pan', width: 14 },
    { header: 'Company Status', key: 'companyStatus', width: 20 },
    { header: 'Annual Turnover', key: 'annualTurnover', width: 22 },
    { header: 'Purpose Code', key: 'purposeCode', width: 14 },
    { header: 'Annual Savings (USD)', key: 'annualSavingsUsd', width: 20 },
    { header: 'Annual Savings (INR)', key: 'annualSavingsInr', width: 20 },
    { header: 'Scope ID', key: 'scopeId', width: 24 },
  ];

  companySheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  companySheet.getRow(1).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF5A189A' },
  };
  companySheet.views = [{ state: 'frozen', ySplit: 1 }];

  for (const row of companyRows) {
    const l = row.lead;
    const competitorTags = Array.isArray(l?.competitorTags) ? l.competitorTags : [];
    companySheet.addRow({
      companyKey: row.companyKey,
      companyName: row.companyName,
      scopeName: scopeNameById.get(row.scopeId) || row.scopeId,
      leadId: row.leadId,
      domain: row.domain,
      city: row.city,
      country: row.country,
      qualificationTier: l?.qualificationTier || '',
      icpSegment: l?.icpSegment || '',
      pipelineStatus: l?.pipelineStatus || '',
      isQualified: l ? (l.isQualified ? 'YES' : 'NO') : '',
      competitorTags: competitorTags.join('; '),
      competitorEvidence: l?.competitorEvidence || '',
      contactsCount: row.contactsCount,
      primaryContactName: row.primaryContactName,
      primaryContactRole: row.primaryContactRole,
      allContactsSummary: row.allContactsSummary,
      primaryEmail: row.primaryEmail,
      allEmails: row.allEmails.join('; '),
      bestEmailConfidence: row.bestEmailConfidence,
      mxValid: row.mxValid ? 'YES' : 'NO',
      primaryPhone: row.primaryPhone,
      allPhones: row.allPhones.join('; '),
      linkedinIds: row.linkedinIds.join('; '),
      linkedinUrls: row.linkedinUrls.join('; '),
      dins: row.dins.join('; '),
      legalName: l?.legalName || '',
      entityType: l?.entityType || '',
      cin: l?.cin || '',
      llpin: l?.llpin || '',
      gstin: l?.gstin || '',
      pan: l?.pan || '',
      companyStatus: l?.companyStatus || '',
      annualTurnover: l?.annualTurnover || '',
      purposeCode: l?.purposeCode || '',
      annualSavingsUsd: l?.annualSavingsUsd || 0,
      annualSavingsInr: l?.annualSavingsInr || 0,
      scopeId: row.scopeId,
    });
  }

  // Sheet 2: Contact_Details (Individual contacts linked back to Sheet 1 via Company Key & Lead ID)
  const contactSheet = workbook.addWorksheet('Contact_Details');
  contactSheet.columns = [
    { header: 'Company Key (Domain)', key: 'companyKey', width: 26 },
    { header: 'Company Name', key: 'companyName', width: 28 },
    { header: 'Scope Name', key: 'scopeName', width: 26 },
    { header: 'Lead ID', key: 'leadId', width: 24 },
    { header: 'Domain', key: 'domain', width: 24 },
    { header: 'Full Name', key: 'fullName', width: 24 },
    { header: 'Normalized Role', key: 'normalizedRole', width: 22 },
    { header: 'Raw Title', key: 'rawTitle', width: 26 },
    { header: 'DIN', key: 'din', width: 14 },
    { header: 'Email', key: 'email', width: 30 },
    { header: 'Phone / Mobile', key: 'phone', width: 20 },
    { header: 'Email Confidence', key: 'emailConfidence', width: 16 },
    { header: 'MX Valid', key: 'mxValid', width: 10 },
    { header: 'LinkedIn ID', key: 'linkedinId', width: 24 },
    { header: 'LinkedIn URL', key: 'linkedinUrl', width: 36 },
    { header: 'Scope ID', key: 'scopeId', width: 24 },
    { header: 'Source Note', key: 'sourceNote', width: 28 },
  ];

  contactSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  contactSheet.getRow(1).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1A1A1A' },
  };
  contactSheet.views = [{ state: 'frozen', ySplit: 1 }];

  for (const row of companyRows) {
    for (const c of row.contacts) {
      const effectiveScopeId = c.scopeId || row.scopeId;
      contactSheet.addRow({
        companyKey: row.companyKey || normalizeCompanyKey(c.domain, c.companyName, c.leadId),
        companyName: c.companyName || row.companyName,
        scopeName: scopeNameById.get(effectiveScopeId) || effectiveScopeId,
        leadId: c.leadId || row.leadId,
        domain: c.domain || row.domain,
        fullName: c.fullName || '',
        normalizedRole: c.normalizedRole || '',
        rawTitle: c.rawTitle || '',
        din: c.din || '',
        email: c.email || '',
        phone: c.phone || '',
        emailConfidence: c.emailConfidence || '',
        mxValid: c.mxValid ? 'YES' : 'NO',
        linkedinId: extractLinkedInPersonalId(c.linkedinUrl),
        linkedinUrl: c.linkedinUrl || '',
        scopeId: effectiveScopeId,
        sourceNote: c.sourceNote || '',
      });
    }
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

export async function buildObservabilityWorkbook(params: {
  techLogs: TechLogEntry[];
  versionChanges?: AppVersionChangeRecord[];
  runs?: PipelineRunRecord[];
  scopes?: Array<{ scopeId: string; name: string }>;
}): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Jio Vantage Super Admin Observability';
  workbook.created = new Date();

  const scopeNameById = new Map<string, string>();
  for (const s of params.scopes || []) {
    if (s?.scopeId && s?.name) scopeNameById.set(s.scopeId, s.name);
  }

  // Sheet 1: Technical_Calls_Log
  const logsSheet = workbook.addWorksheet('Technical_Calls_Log');
  logsSheet.columns = [
    { header: 'Timestamp', key: 'timestamp', width: 24 },
    { header: 'Level', key: 'level', width: 10 },
    { header: 'Subsystem', key: 'subsystem', width: 14 },
    { header: 'Run ID', key: 'runId', width: 24 },
    { header: 'Scope', key: 'scopeName', width: 24 },
    { header: 'Provider', key: 'provider', width: 14 },
    { header: 'Model', key: 'model', width: 24 },
    { header: 'Method', key: 'method', width: 10 },
    { header: 'Path / Target URL', key: 'target', width: 42 },
    { header: 'Domain', key: 'domain', width: 24 },
    { header: 'HTTP Status', key: 'status', width: 12 },
    { header: 'Duration (ms)', key: 'durationMs', width: 14 },
    { header: 'Actor', key: 'actorEmail', width: 26 },
    { header: 'Message', key: 'message', width: 48 },
    { header: 'Technical Details', key: 'details', width: 60 },
  ];
  logsSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  logsSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF5A189A' } };
  logsSheet.views = [{ state: 'frozen', ySplit: 1 }];

  for (const log of params.techLogs || []) {
    logsSheet.addRow({
      timestamp: log.timestamp || '',
      level: (log.level || 'info').toUpperCase(),
      subsystem: log.subsystem || 'service',
      runId: log.runId || '',
      scopeName: log.scopeId ? scopeNameById.get(log.scopeId) || log.scopeId : '',
      provider: log.provider || '',
      model: log.model || '',
      method: log.method || '',
      target: log.targetUrl || log.path || '',
      domain: log.domain || '',
      status: log.status ?? '',
      durationMs: log.durationMs ?? '',
      actorEmail: log.actorEmail || '',
      message: log.message || '',
      details: log.details || log.stack || '',
    });
  }

  // Sheet 2: Version_Change_Audit
  const verSheet = workbook.addWorksheet('Version_Change_Audit');
  verSheet.columns = [
    { header: 'Change ID', key: 'changeId', width: 24 },
    { header: 'App Version', key: 'appVersion', width: 16 },
    { header: 'Category', key: 'category', width: 16 },
    { header: 'Action', key: 'action', width: 12 },
    { header: 'Target Name', key: 'targetName', width: 28 },
    { header: 'Target ID', key: 'targetId', width: 24 },
    { header: 'Scope', key: 'scopeName', width: 24 },
    { header: 'Actor Email', key: 'actorEmail', width: 26 },
    { header: 'Actor Role', key: 'actorRole', width: 20 },
    { header: 'Change Summary', key: 'summary', width: 52 },
    { header: 'Before State (JSON)', key: 'beforeJson', width: 48 },
    { header: 'After State (JSON)', key: 'afterJson', width: 48 },
  ];
  verSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  verSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1A1A1A' } };
  verSheet.views = [{ state: 'frozen', ySplit: 1 }];

  for (const chg of params.versionChanges || []) {
    verSheet.addRow({
      changeId: chg.changeId || '',
      appVersion: chg.appVersion || '',
      category: chg.category || '',
      action: chg.action || '',
      targetName: chg.targetName || '',
      targetId: chg.targetId || '',
      scopeName: chg.scopeId ? scopeNameById.get(chg.scopeId) || chg.scopeId : '',
      actorEmail: chg.actorEmail || '',
      actorRole: chg.actorRole || '',
      summary: chg.summary || '',
      beforeJson: chg.beforeJson || '',
      afterJson: chg.afterJson || '',
    });
  }

  // Sheet 3: Run_Observability_Summary
  const runSheet = workbook.addWorksheet('Run_Observability_Summary');
  runSheet.columns = [
    { header: 'Run ID', key: 'runId', width: 24 },
    { header: 'Scope Name', key: 'scopeName', width: 28 },
    { header: 'Trigger Mode', key: 'triggerMode', width: 18 },
    { header: 'Status', key: 'status', width: 14 },
    { header: 'AI Mode', key: 'aiMode', width: 16 },
    { header: 'Primary Model', key: 'primaryModel', width: 24 },
    { header: 'Used Fallback', key: 'usedFallback', width: 14 },
    { header: 'Fallback Count', key: 'fallbackCount', width: 14 },
    { header: 'Discovered', key: 'discoveredCount', width: 12 },
    { header: 'Crawled', key: 'crawledCount', width: 12 },
    { header: 'Enriched', key: 'enrichedCount', width: 12 },
    { header: 'Contacts', key: 'contactsFoundCount', width: 12 },
    { header: 'Failed', key: 'failedCount', width: 12 },
    { header: 'Model / Error Notice', key: 'modelNotice', width: 48 },
  ];
  runSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  runSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D9488' } };
  runSheet.views = [{ state: 'frozen', ySplit: 1 }];

  for (const r of params.runs || []) {
    runSheet.addRow({
      runId: r.runId,
      scopeName: r.scopeName || scopeNameById.get(r.scopeId) || r.scopeId,
      triggerMode: r.triggerMode,
      status: r.status,
      aiMode: r.aiMode,
      primaryModel: r.primaryModel,
      usedFallback: r.usedFallback ? 'YES' : 'NO',
      fallbackCount: r.fallbackCount || 0,
      discoveredCount: r.discoveredCount || 0,
      crawledCount: r.crawledCount || 0,
      enrichedCount: r.enrichedCount || 0,
      contactsFoundCount: r.contactsFoundCount || 0,
      failedCount: r.failedCount || 0,
      modelNotice: r.modelNotice || '',
    });
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

