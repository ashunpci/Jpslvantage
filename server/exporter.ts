import ExcelJS from 'exceljs';
import type { LeadContactRecord, LeadMasterRecord } from '../src/shared/types.ts';

export async function buildExportWorkbook(
  leads: LeadMasterRecord[],
  contacts: LeadContactRecord[],
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Jio Vantage';
  workbook.created = new Date();

  // Sheet 1: JPSL_Contacts
  const contactSheet = workbook.addWorksheet('JPSL_Contacts');
  contactSheet.columns = [
    { header: 'Lead ID', key: 'leadId', width: 24 },
    { header: 'Company Name', key: 'companyName', width: 28 },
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
    fgColor: { argb: 'FF5A189A' },
  };

  for (const c of contacts || []) {
    const liMatch = (c.linkedinUrl || '').match(/linkedin\.com\/in\/([^/?#]+)/i);
    const linkedinId = liMatch?.[1] ? `in/${liMatch[1].replace(/\/+$/, '')}` : '';
    contactSheet.addRow({
      leadId: c.leadId || '',
      companyName: c.companyName || '',
      domain: c.domain || '',
      fullName: c.fullName || '',
      normalizedRole: c.normalizedRole || '',
      rawTitle: c.rawTitle || '',
      din: c.din || '',
      email: c.email || '',
      phone: c.phone || '',
      emailConfidence: c.emailConfidence || '',
      mxValid: c.mxValid ? 'YES' : 'NO',
      linkedinId,
      linkedinUrl: c.linkedinUrl || '',
      scopeId: c.scopeId || '',
      sourceNote: c.sourceNote || '',
    });
  }

  // Sheet 2: Lead_Master
  const leadSheet = workbook.addWorksheet('Lead_Master');
  leadSheet.columns = [
    { header: 'Lead ID', key: 'leadId', width: 24 },
    { header: 'Scope ID', key: 'scopeId', width: 24 },
    { header: 'Company Name', key: 'companyName', width: 28 },
    { header: 'Domain', key: 'domain', width: 24 },
    { header: 'City', key: 'city', width: 16 },
    { header: 'Country', key: 'country', width: 12 },
    { header: 'Status', key: 'pipelineStatus', width: 14 },
    { header: 'Qualification Tier', key: 'qualificationTier', width: 18 },
    { header: 'ICP Segment', key: 'icpSegment', width: 16 },
    { header: 'Qualified', key: 'isQualified', width: 11 },
    { header: 'Excluded', key: 'isExcluded', width: 11 },
    { header: 'Triggered Exclusions', key: 'triggeredExclusions', width: 22 },
    { header: 'Matched Signals', key: 'matchedSignalsCount', width: 15 },
    { header: 'Legal Entity', key: 'legalName', width: 30 },
    { header: 'Entity Type', key: 'entityType', width: 20 },
    { header: 'CIN', key: 'cin', width: 24 },
    { header: 'LLPIN', key: 'llpin', width: 14 },
    { header: 'GSTIN', key: 'gstin', width: 18 },
    { header: 'PAN', key: 'pan', width: 14 },
    { header: 'Company Status', key: 'companyStatus', width: 20 },
    { header: 'Status Flagged', key: 'statusFlagged', width: 14 },
    { header: 'MCA Confidence', key: 'mcaConfidence', width: 15 },
    { header: 'Annual Turnover', key: 'annualTurnover', width: 22 },
    { header: 'Primary Email', key: 'primaryEmail', width: 28 },
    { header: 'Primary Phone / Mobile', key: 'primaryPhone', width: 20 },
    { header: 'Public Forums Scraped', key: 'forumSourcesCount', width: 18 },
    { header: 'Purpose Code', key: 'purposeCode', width: 14 },
    { header: 'Annual Savings (USD)', key: 'annualSavingsUsd', width: 20 },
    { header: 'Annual Savings (INR)', key: 'annualSavingsInr', width: 20 },
    { header: 'Contacts Found', key: 'contactsCount', width: 15 },
    { header: 'Active Model', key: 'activeModel', width: 24 },
    { header: 'Fallback Used', key: 'usedFallback', width: 14 },
  ];

  leadSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  leadSheet.getRow(1).fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1A1A1A' },
  };

  for (const l of leads || []) {
    leadSheet.addRow({
      leadId: l.leadId || '',
      scopeId: l.scopeId || '',
      companyName: l.companyName || '',
      domain: l.domain || '',
      city: l.city || '',
      country: l.country || '',
      pipelineStatus: l.pipelineStatus || '',
      qualificationTier: l.qualificationTier || '',
      icpSegment: l.icpSegment || '',
      isQualified: l.isQualified ? 'YES' : 'NO',
      isExcluded: l.isExcluded ? 'YES' : 'NO',
      triggeredExclusions: (l.triggeredExclusions || []).join(', '),
      matchedSignalsCount: l.matchedSignalsCount || 0,
      legalName: l.legalName || '',
      entityType: l.entityType || '',
      cin: l.cin || '',
      llpin: l.llpin || '',
      gstin: l.gstin || '',
      pan: l.pan || '',
      companyStatus: l.companyStatus || '',
      statusFlagged: l.statusFlagged ? 'YES' : 'NO',
      mcaConfidence: l.mcaConfidence || '',
      annualTurnover: l.annualTurnover || '',
      primaryEmail: l.primaryEmail || '',
      primaryPhone: l.primaryPhone || '',
      forumSourcesCount: l.forumSourcesCount || 0,
      purposeCode: l.purposeCode || '',
      annualSavingsUsd: l.annualSavingsUsd || 0,
      annualSavingsInr: l.annualSavingsInr || 0,
      contactsCount: l.contactsCount || 0,
      activeModel: l.activeModel || '',
      usedFallback: l.usedFallback ? 'YES' : 'NO',
    });
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
