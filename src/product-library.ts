import {product, uid, type LibraryProduct, type ParamRow, type PickedProductFields, type Product, type Variant} from './domain.ts';

type LibraryProductInput = Omit<LibraryProduct, 'id' | 'version' | 'updated' | 'disabled'>;
type WriteBackField = keyof PickedProductFields;
const writeBackFields: WriteBackField[] = ['name', 'model', 'unit', 'price', 'images', 'params', 'hsCode', 'label'];

export const create = (value: LibraryProductInput, updated = new Date().toISOString()): LibraryProduct =>
  ({...structuredClone(value), id: uid(), version: 1, disabled: false, updated});

export const update = (previous: LibraryProduct, changes: Partial<LibraryProductInput & {disabled: boolean}>, updated = new Date().toISOString()): LibraryProduct =>
  ({...structuredClone({...previous, ...changes}), id: previous.id, version: previous.version + 1, updated});

export function duplicate(source: LibraryProduct, name: string, updated?: string): LibraryProduct {
  const {id: _id, version: _version, disabled: _disabled, updated: _updated, ...value} = source;
  return create({...value, name}, updated);
}
export const disable = (source: LibraryProduct, updated?: string) => update(source, {disabled: true}, updated);
export const restore = (source: LibraryProduct, updated?: string) => update(source, {disabled: false}, updated);

export function choosePrintImages(images: readonly string[], selected?: readonly string[]): string[] {
  if (selected === undefined) return images.slice(0, 1);
  const available = new Set(images);
  return [...new Set(selected)].filter(hash => available.has(hash)).slice(0, 3);
}

function variantParams(base: ParamRow[], overrides: ParamRow[] = []): ParamRow[] {
  const rows = new Map(base.map(row => [row.id, row]));
  for (const row of overrides) rows.set(row.id, row);
  return [...rows.values()];
}

function libraryFields(source: LibraryProduct, variant?: Variant): PickedProductFields {
  const {name, model, unit, images, hsCode} = source;
  return {name, model, unit, images, hsCode, price: variant?.price ?? source.price,
    params: variant ? variantParams(source.params, variant.params) : source.params, label: variant?.label};
}

export function pickIntoOrder(source: LibraryProduct): Product[] {
  if (source.disabled) throw new Error('这个产品已停用');
  const variants = source.variants?.length ? source.variants : [undefined];
  const groupId = variants[0] ? uid() : undefined;
  return variants.map(variant => {
    const fields = libraryFields(source, variant);
    const {label, ...values} = structuredClone(fields);
    return {
      ...product(), ...values, spec: label ?? '', libraryId: source.id,
      printImages: choosePrintImages(values.images),
      ...(groupId ? {block: {id: groupId}, variantOf: groupId} : {}),
      picked: {libraryId: source.id, version: source.version,
        snapshot: structuredClone({...fields, variantId: variant?.id})},
    };
  });
}

export function mergeBlock(products: Product[], ids: readonly string[], title?: string): Product[] {
  const selected = new Set(ids);
  const start = products.findIndex(row => selected.has(row.id));
  const rows = products.slice(start, start + selected.size);
  if (start < 0 || rows.length < 2 || rows.length !== selected.size || rows.some(row => !selected.has(row.id)))
    throw new Error('请选择相邻的产品行');
  const groups = new Set(rows.flatMap(row => row.block ? [row.block.id] : []));
  if (products.some(row => row.block && groups.has(row.block.id) && !selected.has(row.id)))
    throw new Error('请选中原分组的所有产品行');
  const block = {id: uid(), title};
  return products.map(row => selected.has(row.id) ? {...row, block: {...block}} : row);
}

export function splitBlock(products: Product[], blockId: string): Product[] {
  return products.map(row => {
    if (row.block?.id !== blockId) return row;
    const {block: _block, variantOf: _variantOf, ...rest} = row;
    return rest;
  });
}

function orderFields(row: Product, variantId?: string): PickedProductFields {
  const {name, model, unit, price, hsCode} = row;
  return {name, model, unit, price, hsCode, images: row.images ?? [], params: row.params ?? [],
    label: variantId === undefined ? undefined : row.spec};
}

function matches(field: WriteBackField, left: PickedProductFields, right: PickedProductFields): boolean {
  if (field === 'params') {
    return left.params.length === right.params.length && left.params.every(({id, name, value}, i) => {
      const other = right.params[i];
      return id === other.id && name === other.name && value === other.value;
    });
  }
  if (field === 'images') {
    return left.images.length === right.images.length && left.images.every((hash, i) => hash === right.images[i]);
  }
  return left[field] === right[field];
}

export function diffForWriteBack(row: Product, library: LibraryProduct) {
  const picked = row.picked;
  if (!picked || picked.libraryId !== library.id) throw new Error('找不到这行对应的库产品');
  const {snapshot} = picked;
  const variant = library.variants?.find(item => item.id === snapshot.variantId);
  if (snapshot.variantId !== undefined && !variant) throw new Error('库里已没有这个规格');
  const order = orderFields(row, variant?.id);
  const current = libraryFields(library, variant);
  return writeBackFields.filter(field => !matches(field, order, snapshot)).map(field => ({
    field, order: structuredClone(order[field]), library: structuredClone(current[field]),
    conflict: library.version > picked.version && !matches(field, current, snapshot.library ?? snapshot)
      && !matches(field, current, order),
  }));
}

export function applyWriteBack(row: Product, library: LibraryProduct, confirmed: readonly WriteBackField[],
  overwriteConflicts: readonly WriteBackField[] = [], updated?: string): {product: Product; library: LibraryProduct} {
  const changes = diffForWriteBack(row, library).filter(({field, conflict}) =>
    confirmed.includes(field) && (!conflict || overwriteConflicts.includes(field)));
  if (!changes.length) return {product: row, library};

  const variantId = row.picked!.snapshot.variantId;
  const order = orderFields(row, variantId);
  const patch: Partial<LibraryProductInput> = {};
  let variants = library.variants;
  if (variantId !== undefined) {
    variants = variants!.map(variant => {
      if (variant.id !== variantId) return variant;
      const next = {...variant};
      if (changes.some(({field}) => field === 'price')) next.price = order.price;
      if (changes.some(({field}) => field === 'label')) next.label = order.label!;
      if (changes.some(({field}) => field === 'params')) {
        const orderRows = new Map(order.params.map(param => [param.id, param]));
        const baseRows = new Map(library.params.map(param => [param.id, param]));
        if (library.params.some(param => !orderRows.has(param.id)))
          throw new Error('请在产品库修改所有规格共用的参数');
        next.params = order.params.filter(param => {
          const base = baseRows.get(param.id);
          return !base || base.name !== param.name || base.value !== param.value;
        });
      }
      return next;
    });
  }
  for (const {field} of changes) {
    if (field === 'label' || (variantId !== undefined && (field === 'price' || field === 'params'))) continue;
    Object.assign(patch, {[field]: order[field]});
  }
  const saved = update(library, {...patch, variants}, updated);
  // The order can keep its own values after confirmation. Compare future library
  // edits against what was actually saved, separately from future order edits.
  const current = libraryFields(saved, saved.variants?.find(variant => variant.id === variantId));
  const snapshot = structuredClone({...order, variantId, library: current});
  return {library: saved, product: {...row, picked: {libraryId: saved.id, version: saved.version, snapshot}}};
}
