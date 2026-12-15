import type { LeadMasterRecord, PipelineStageMode } from './types.ts';

export type CriteriaReEnrichSelectionMode =
  | 'all_leads'
  | 'non_qualified_only'
  | 'qualified_only'
  | 'selected_ids';

export interface BulkDeleteSummary {
  requestedCount: number;
  deletableLeads: LeadMasterRecord[];
  blockedLeads: LeadMasterRecord[];
  deletableIds: string[];
}

/**
 * Returns all leads in a scope that were last harvested or updated by a specific scope run.
 */
export function selectLeadsForScopeRun(
  leads: LeadMasterRecord[],
  scopeId: string,
  runId: string,
): LeadMasterRecord[] {
  const cleanScopeId = (scopeId || '').trim();
  const cleanRunId = (runId || '').trim();
  if (!cleanRunId) return [];
  return leads.filter(
    (lead) =>
      lead.lastRunId === cleanRunId && (!cleanScopeId || lead.scopeId === cleanScopeId),
  );
}

/**
 * Partitions a requested set of lead IDs into deletable vs permission-blocked leads.
 */
export function computeBulkDeleteSummary(
  leads: LeadMasterRecord[],
  targetIds: Iterable<string>,
  canDeleteLead: (lead: LeadMasterRecord) => boolean,
): BulkDeleteSummary {
  const idSet = new Set<string>();
  for (const id of targetIds) {
    if (id) idSet.add(id);
  }
  const matched = leads.filter((l) => idSet.has(l.leadId));
  const deletableLeads: LeadMasterRecord[] = [];
  const blockedLeads: LeadMasterRecord[] = [];

  for (const lead of matched) {
    if (canDeleteLead(lead)) {
      deletableLeads.push(lead);
    } else {
      blockedLeads.push(lead);
    }
  }

  return {
    requestedCount: matched.length,
    deletableLeads,
    blockedLeads,
    deletableIds: deletableLeads.map((l) => l.leadId),
  };
}

/**
 * Selects target leads for criteria-change re-audit (Stage 3 -> 4) or additional Stage 4 enrichment.
 */
export function selectLeadsForCriteriaReEnrichment(
  leads: LeadMasterRecord[],
  scopeId: string,
  options: {
    mode?: CriteriaReEnrichSelectionMode;
    runId?: string;
    targetLeadIds?: string[];
    maxBatch?: number;
  } = {},
): LeadMasterRecord[] {
  const scoped = leads.filter((l) => l.scopeId === scopeId);
  const runFiltered = options.runId
    ? scoped.filter((l) => l.lastRunId === options.runId)
    : scoped;

  let chosen: LeadMasterRecord[];
  if (options.targetLeadIds && options.targetLeadIds.length > 0) {
    const idOrder = new Map<string, number>();
    options.targetLeadIds.forEach((id, idx) => {
      if (!idOrder.has(id)) idOrder.set(id, idx);
    });
    chosen = runFiltered
      .filter((l) => idOrder.has(l.leadId))
      .sort((a, b) => (idOrder.get(a.leadId) ?? 0) - (idOrder.get(b.leadId) ?? 0));
  } else {
    const mode = options.mode || 'all_leads';
    if (mode === 'non_qualified_only') {
      chosen = runFiltered.filter(
        (l) =>
          l.qualificationTier !== 'TIER_1_CLEAN' &&
          l.qualificationTier !== 'TIER_2_OVERCAP',
      );
    } else if (mode === 'qualified_only') {
      chosen = runFiltered.filter(
        (l) =>
          l.qualificationTier === 'TIER_1_CLEAN' ||
          l.qualificationTier === 'TIER_2_OVERCAP',
      );
    } else {
      chosen = runFiltered;
    }
  }

  if (options.maxBatch && options.maxBatch > 0) {
    return chosen.slice(0, options.maxBatch);
  }
  return chosen;
}

/**
 * Determines whether Stage 4 enrichment should execute for a lead during a pipeline run.
 */
export function shouldExecuteStage4ForLead(params: {
  stageMode: PipelineStageMode;
  effectiveTier: string;
  existingPipelineStatus?: string;
  autoEnrichTier1And2?: boolean;
  forceEnrichAll?: boolean;
  skipAlreadyEnriched?: boolean;
}): boolean {
  const isQualified =
    params.effectiveTier === 'TIER_1_CLEAN' ||
    params.effectiveTier === 'TIER_2_OVERCAP';
  const alreadyEnriched = params.existingPipelineStatus === 'ENRICHED';

  // Explicit operator override to force additional enrichment on targeted leads
  if (params.stageMode === 'stage_4_enrich' && params.forceEnrichAll) {
    return true;
  }

  // Criteria-change re-audit + additional enrichment (Stages 3 -> 4)
  if (params.stageMode === 'from_stage_3_to_4') {
    if (!isQualified) return false;
    if (params.skipAlreadyEnriched && alreadyEnriched) return false;
    return true;
  }

  if (!isQualified) return false;

  return (
    params.stageMode === 'stage_4_enrich' ||
    Boolean(params.forceEnrichAll) ||
    Boolean(params.autoEnrichTier1And2)
  );
}
