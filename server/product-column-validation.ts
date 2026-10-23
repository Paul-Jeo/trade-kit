import {defaultProductColumns, orderProductColumns, type ProductColumn, type Quote} from '../src/domain.ts';

// Saving and PDF validation use the same keys as the editor's default columns.
export function validProductColumn(column: ProductColumn, docType: Quote['docType']) {
  if (column.type !== undefined) return ['text', 'number', 'date', 'image', 'select'].includes(column.type) && column.key.startsWith('custom-');
  const builtin = docType === 'order' ? orderProductColumns : defaultProductColumns;
  return builtin.some(c => c.key === column.key);
}
