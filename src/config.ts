import type {Config} from './types.js';
import type {CountryCode} from 'libphonenumber-js';
import {isSupportedCountry} from 'libphonenumber-js/max';
import {UUID} from './studentIdentity.js';
const defaults=['https://slidestudio.technikh.com','https://htmlstudio.technikh.com','https://sheetstudio.technikh.com'];
export function readConfig(env:NodeJS.ProcessEnv=process.env):Config{
  const production=env.NODE_ENV==='production';
  const publicUrl=new URL(env.SSO_PUBLIC_URL||'http://localhost:3001');
  const validOrigin=(url:URL)=>!url.hostname.includes('*')&&url.origin===url.href.replace(/\/$/,'')&&!url.username&&!url.password;
  if(!validOrigin(publicUrl)||(production&&(publicUrl.protocol!=='https:'||!publicUrl.hostname.endsWith('.technikh.com'))))throw new Error('Set SSO_PUBLIC_URL to a dedicated HTTPS *.technikh.com origin in production.');
  const origins=(env.ALLOWED_ORIGINS||defaults.join(',')).split(',').map(s=>s.trim());
  for(const origin of origins){const url=new URL(origin);if(!validOrigin(url)||url.origin!==origin||(production&&(url.protocol!=='https:'||!url.hostname.endsWith('.technikh.com'))))throw new Error('ALLOWED_ORIGINS must contain exact allowed origins, without paths or wildcards.');}
  const supabase=new URL(env.SUPABASE_URL||'');
  if(!validOrigin(supabase)||supabase.protocol!=='https:')throw new Error('SUPABASE_URL must be an HTTPS origin.');
  const encryptionKey=Buffer.from(env.SESSION_ENCRYPTION_KEY||'','base64');
  if(encryptionKey.length!==32)throw new Error('SESSION_ENCRYPTION_KEY must decode to 32 random bytes.');
  const hours=Number(env.SESSION_HOURS||8),trustProxy=Number(env.TRUST_PROXY_HOPS||0),port=Number(env.PORT||3001);
  if(!Number.isFinite(hours)||hours<.1||hours>24||!Number.isInteger(trustProxy)||trustProxy<0||trustProxy>10||!Number.isInteger(port)||port<1||port>65535)throw new Error('Invalid session, port or proxy configuration.');
  if(!env.DATABASE_URL)throw new Error('DATABASE_URL is required.');
  const database=new URL(env.DATABASE_URL);
  if(!['postgres:','postgresql:'].includes(database.protocol)||[...database.searchParams.keys()].some(key=>key.toLowerCase().startsWith('ssl')))throw new Error('Use a PostgreSQL DATABASE_URL without SSL query parameters; configure DATABASE_SSL instead.');
  if(production&&env.DATABASE_SSL!=='true')throw new Error('Production requires DATABASE_SSL=true with certificate verification.');
  const schoolId=env.SCHOOL_ID,phoneCountry=env.PHONE_DEFAULT_COUNTRY;
  if(typeof schoolId!=='string'||!UUID.test(schoolId))throw new Error('SCHOOL_ID must be the configured school UUID.');
  if(typeof phoneCountry!=='string'||!isSupportedCountry(phoneCountry))throw new Error('Set PHONE_DEFAULT_COUNTRY to the school’s confirmed country code.');
  const apps={slidestudio:env.SLIDESTUDIO_RPC??'slide_studio_student_action',htmlstudio:env.HTMLSTUDIO_RPC||'',sheetstudio:env.SHEETSTUDIO_RPC||''};
  for(const rpc of Object.values(apps))if(rpc&&!/^[a-z][a-z0-9_]{0,62}$/.test(rpc))throw new Error('Invalid configured RPC name.');
  return {production,publicUrl:publicUrl.origin,origins,project:supabase.origin,schoolId:schoolId.toLowerCase(),phoneCountry:phoneCountry as CountryCode,encryptionKey,sessionMs:hours*3600000,trustProxy,port,databaseUrl:env.DATABASE_URL,databaseSsl:env.DATABASE_SSL==='true',apps};
}
