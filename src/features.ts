// Phase 2 (product library, glossary page, parameter-sheet quotation) behind one switch.
// To roll back after release, push a commit setting `enabled` to false: the pages and the
// parameter-sheet layout disappear, while saved library and glossary data stay valid and untouched.
export const phase2 = {enabled: true};
// Phase 3 (customer library). Same rollback rule: set `enabled` to false, data stays.
export const phase3 = {enabled: true};
// Phase 4 (order stages). Same rollback rule: set `enabled` to false, data stays.
export const phase4 = {enabled: true};
// Phase 5 (English, Spanish, German and French contracts). Same rollback rule: set `enabled` to false, data stays.
export const phase5 = {enabled: true};
// Phase 6 (company seal). Same rollback rule: set `enabled` to false, data stays.
export const phase6 = {enabled: true};
