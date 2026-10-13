import {company, type Company} from './domain.ts';

// User-approved company profile, copied verbatim from the existing quotation profile.
// Match the source field so another company's quote never receives this identity.
export const companyVietnamese = {
 name: 'Công ty TNHH Sản phẩm Thủy tinh Đông Minh, Thành Sa, Tỉnh Hà Bắc',
 address: 'Thôn Tây Phùng, Thành Sa, Thành phố Hình Đài, Tỉnh Hà Bắc',
 partner: 'Công ty TNHH Thương mại Quốc tế Hoa Vượng Việt Nam',
 partnerAddress: 'Số 110A ngõ 565 Đường Bát Khối, Phường Long Biên, TP Hà Nội',
} as const;
export function fixedCompanyText(key: keyof Company, source: string) {
 return key in companyVietnamese && source.trim() === company[key]
  ? companyVietnamese[key as keyof typeof companyVietnamese] : undefined;
}
