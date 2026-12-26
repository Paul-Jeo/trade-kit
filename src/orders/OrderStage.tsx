import type {DocType} from '../domain';
import {stageDocs, stageOrder, type Stage} from './stage';

export const stageNames: Record<Stage, string> = {quote: '报价', deal: '成交', shipping: '发货'};
export const stageOfDoc = (doc: DocType): Stage => stageOrder.find(s => stageDocs[s].includes(doc))!;
export const stageIndex = (s: Stage) => stageOrder.indexOf(s);
