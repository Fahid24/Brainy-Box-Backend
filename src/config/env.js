import 'dotenv/config';

const required = (key) => {
  const v = process.env[key];
  if (!v) console.warn(`[config] Missing env var: ${key}`);
  return v;
};

export const config = {
  port: parseInt(process.env.PORT || '4000', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  corsOrigin: process.env.CORS_ORIGIN || '*', // Allow all origins by default, but can be set to a specific domain in production
  mockMode: process.env.MOCK_MODE === 'true',
  mock: {
    woo:
      process.env.MOCK_WOO === 'true' ||
      (process.env.MOCK_WOO !== 'false' && process.env.MOCK_MODE === 'true'),
    pathao:
      process.env.MOCK_PATHAO === 'true' ||
      (process.env.MOCK_PATHAO !== 'false' && process.env.MOCK_MODE === 'true'),
  },

  woo: {
    url: required('WOO_URL'),
    consumerKey: required('WOO_CONSUMER_KEY'),
    consumerSecret: required('WOO_CONSUMER_SECRET'),
    version: process.env.WOO_VERSION || 'wc/v3',
    pageSize: Math.min(parseInt(process.env.WOO_PAGE_SIZE || '100', 10), 100),
    costMetaKey: process.env.WOO_COST_META_KEY || '_wc_cog_cost',
    pathaoConsignmentMetaKey:
      process.env.WOO_PATHAO_META_KEY || '_pathao_consignment_id',
  },

  // WordPress Application Password — required for media uploads
  // (Woo consumer keys don't authenticate against /wp-json/wp/v2/*).
  // Create at: WP Admin → Users → your user → Application Passwords.
  wp: {
    username: process.env.WP_USERNAME || null,
    appPassword: process.env.WP_APP_PASSWORD || null,
  },

  pathao: {
    baseUrl: required('PATHAO_BASE_URL'),
    clientId: required('PATHAO_CLIENT_ID'),
    clientSecret: required('PATHAO_CLIENT_SECRET'),
    username: required('PATHAO_USERNAME'),
    password: required('PATHAO_PASSWORD'),
    storeId: process.env.PATHAO_STORE_ID,
  },

  cache: {
    ttl: parseInt(process.env.CACHE_TTL_SECONDS || '300', 10),
  },

  inventory: {
    lowStockThreshold: parseInt(process.env.LOW_STOCK_THRESHOLD || '5', 10),
  },

  auth: {
    mongoUri: required('MONGODB_URI'),
    jwtSecret: process.env.JWT_SECRET || 'change-me-in-production',
    jwtExpiry: process.env.JWT_EXPIRY || '7d',
    seedAdminEmail: process.env.SEED_ADMIN_EMAIL || 'admin@brainybox.local',
    seedAdminPassword: process.env.SEED_ADMIN_PASSWORD || null,
    seedAdminName: process.env.SEED_ADMIN_NAME || 'Admin',
  },
};
