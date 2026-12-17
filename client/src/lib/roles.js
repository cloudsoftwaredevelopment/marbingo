// Role matrix (mirrors server requireRole checks).
export const CAN = {
  reports: ['MANAGER', 'INVENTORY'],
  items: ['MANAGER', 'INVENTORY'],
  pos: ['MANAGER', 'CASHIER'],
  orders: ['MANAGER', 'INVENTORY', 'AGENT'],
  orderActions: ['MANAGER', 'INVENTORY'],
  orderBook: ['MANAGER', 'INVENTORY'],
  stores: ['MANAGER', 'INVENTORY'],
  trucks: ['MANAGER', 'INVENTORY'],
  truckApprove: ['MANAGER'],
  storesMerge: ['MANAGER'],
  orderApprove: ['MANAGER'],
  receivables: ['MANAGER', 'INVENTORY'],
  stockEdit: ['MANAGER', 'INVENTORY'],
  paymentVoid: ['MANAGER'],
  map: ['MANAGER'],
  visits: ['MANAGER', 'INVENTORY', 'CASHIER'],
  admin: ['MANAGER']
};
export const can = (user, cap) => !!user && CAN[cap].includes(user.role);
export const homePath = (user) => (user?.role === 'AGENT' ? '/orders' : can(user, 'reports') ? '/' : '/pos');
