// Standard website fees in KRW. Each price column is [amount] or [low, high].
export const reviewed = '2026-12-03';
export const fees = [
  { id: 'checkup-cleaning', names: ['Checkup and cleaning (including weekends)', '검진·스케일링'], unit: ['Per visit', '1회 방문'], prices: [[26000], [80000]] },
  { id: 'whitening', names: ['Teeth whitening', '치아 미백'], unit: ['Per 15-minute cycle', '15분 1사이클'], prices: [[120000], [120000]] },
  { id: 'fillings', names: ['Cavity filling', '충치 충전'], unit: ['Per tooth', '치아 1개'], prices: [[100000,150000], [100000,150000]] },
  { id: 'crowns', names: ['Dental crown', '크라운'], unit: ['Per tooth', '치아 1개'], prices: [[400000,500000], [600000,700000]] },
  { id: 'veneers', names: ['Veneer', '라미네이트'], unit: ['Per tooth', '치아 1개'], prices: [[200000,450000], [400000,700000]] },
  { id: 'dental-implants', names: ['Dental implant', '임플란트'], unit: ['Per tooth', '치아 1개'], prices: [[700000,900000], [1000000,1500000]] },
  { id: 'extraction', names: ['Tooth extraction', '발치'], unit: ['Per tooth · estimate', '치아 1개 · 예상 비용'], prices: [[20000], [80000,100000]] },
];

export const rootCanal = {
  id: 'root-canal', names: ['Root canal treatment', '신경치료(근관치료)'],
  unit: ['Per tooth for the full course of root canal treatment', '치아 1개당 신경치료 전체 과정 기준'],
  range: [240000, 500000]
};

export const questions = [
  { id: 'insurance-prices', en: ['How do the insurance columns work?', 'The columns show clinic fees by active Korean National Health Insurance enrollment. Eligibility for covered care is checked separately. For a cavity filling, the extent of the decay determines the fee within the listed range.'], ko: ['건강보험 가입 여부에 따른 금액은 어떻게 보나요?', '두 열은 국내 건강보험 가입 여부에 따른 병원 안내 금액입니다. 실제 급여 적용 여부는 별도로 확인합니다. 충치 충전 비용은 충치의 범위에 따라 표에 표시된 범위에서 달라집니다.'] },
  { id: 'implant-prices', en: ['What is included in the implant fee?', 'Ask for a written estimate for the tooth being treated. It should specify the implant components, the crown and any additional procedures your dentist recommends, such as bone grafting.'], ko: ['임플란트 비용에 무엇이 포함되나요?', '치료할 치아의 견적에서 임플란트 구성품과 크라운, 뼈이식처럼 추가로 권하는 처치의 포함 여부를 확인하세요.'] },
  { id: 'veneer-prices', en: ['How much is a porcelain veneer per tooth?', 'The standard fee for a Rosetta porcelain veneer is ₩300,000 per tooth. If you are visiting from abroad or do not have Korean National Health Insurance, confirm your Rosetta fee with us first. For IPS e.max porcelain or composite resin, ask for a separate quote. Ask us to list the material, number of teeth, any additional procedures and applicable taxes in your estimate.'], ko: ['라미네이트는 재료에 따라 비용이 다른가요?', '네. 견적에 적용된 재료와 치아 수를 확인하세요. 로제타 포세린 라미네이트의 기준 수가는 치아 1개당 300,000원입니다. 해외 방문자나 국내 건강보험 미가입자는 본인에게 적용되는 로제타 수가를 병원에서 확인해 주세요.'] },
  { id: 'cleaning-prices', en: ['What does the checkup and cleaning fee cover?', 'The fee is for an examination and scaling in one visit. If imaging or further treatment is recommended, ask what is included in your estimate before proceeding.'], ko: ['검진·스케일링 금액은 어떤 진료 기준인가요?', '한 번 방문해 검진과 스케일링을 받는 기준입니다. 촬영이나 추가 치료를 권유받으면 시작 전에 본인 견적에 포함된 항목을 확인하세요.'] },
  { id: 'price-inclusions', en: ['How much do two, three or four whitening cycles cost?', 'At ₩120,000 per 15-minute cycle, two cycles cost ₩240,000, three cost ₩360,000 and four cost ₩480,000. We waive the 10% VAT for whitening. These examples cover whitening only. Confirm the number of cycles and the cost of any other care before treatment.'], ko: ['미백 비용에 부가세가 더해지나요?', '미백에는 10% 부가세를 추가로 받지 않습니다. 표는 1사이클 기준이며 총액은 진행하기로 한 사이클 수에 따라 달라집니다. 다른 진료는 적용 세금과 추가 처치 비용을 시작 전에 확인하세요.'] },
  { id: 'pinhole-prices', en: ['How much is pinhole surgery for gum recession?', 'The fee is ₩1,000,000 for the upper or lower arch, or ₩2,000,000 for both arches. Your dentist will assess whether this procedure is suitable for you.'], ko: ['잇몸 퇴축 핀홀 수술은 얼마인가요?', '위턱이나 아래턱 중 한 악은 1,000,000원, 양악은 2,000,000원입니다. 본인에게 적합한 시술인지는 진료 시 확인합니다.'] },
  { id: 'aligner-prices', en: ['How can I get a SureSmile estimate?', 'Request an individual consultation. The dentist will review your teeth before confirming your treatment plan, fee and timeline.'], ko: ['슈어스마일 교정 비용은 어떻게 확인하나요?', '개별 상담을 요청해 주세요. 원장이 치아 상태를 검토한 후 본인의 치료계획과 비용, 기간을 안내합니다.'] }
];
