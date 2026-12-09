import { rejectedForMonitoring } from './interview-conclusion.mjs';

export function excludedByInterview(store,t){return t?.kind==='recruitment' && Boolean(t.source?.applicationId) && rejectedForMonitoring(store.candidateState(t.source.applicationId));}
