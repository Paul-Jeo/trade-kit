import {company, type Company} from './domain.ts';

// User-approved company profile, copied verbatim from the existing quotation profile.
// Match the source field so another company's quote never receives this identity.
export const companyVietnamese = {
 name: 'Công ty TNHH Sản phẩm Thủy tinh Đông Minh, Thành Sa, Tỉnh Hà Bắc',
 address: 'Thôn Tây Phùng, Thành Sa, Thành phố Hình Đài, Tỉnh Hà Bắc',
 partner: 'Công ty TNHH Thương mại Quốc tế Hoa Vượng Việt Nam',
 partnerAddress: 'Số 110A ngõ 565 Đường Bát Khối, Phường Long Biên, TP Hà Nội',
} as const;
// Trade documents place either firm in the seller name/address fields, so the
// identity matches by source text within the same kind of field.
const names: Record<string,string> = { [company.name]: companyVietnamese.name, [company.partner]: companyVietnamese.partner };
const addresses: Record<string,string> = { [company.address]: companyVietnamese.address, [company.partnerAddress]: companyVietnamese.partnerAddress };
export function fixedCompanyText(key: keyof Company, source: string) {
 const table = key === 'name' || key === 'partner' ? names : key === 'address' || key === 'partnerAddress' ? addresses : undefined;
 return table && Object.hasOwn(table, source.trim()) ? table[source.trim()] : undefined;
}
