import type { CapacitorConfig } from "@capacitor/cli";

/**
 * المفتاح العام لتوقيع حزم التحديث التلقائي (OTA).
 * المفتاح الخاص المقابل يبقى على الخادم فقط (OTA_PRIVATE_KEY) — لا تضعه هنا أبداً.
 */
const OTA_PUBLIC_KEY = `-----BEGIN RSA PUBLIC KEY-----
MIIBCgKCAQEAoTkuFON8/6vD1HIdGoN0FHDrswTyYWsbkUMFC2k+HCVCAn7M2M7/
tVumqTTkRsOf64XtXUQg64rdUYWFgy6xx/q0/vpoJ/7OzsBJkdE7XYvnLUtwoSwZ
VbHBT2M5Cuuohc0EUF+FFBT5dDCU/gtg7qJW2TktNBB7jH4z5TwqzpuJOsCFhqT5
YG1hRSqhpbvuuFbVTNq/bWU0HrThhmrXQ2WZuNRS1NGjjoBTUpN44FUEOL3ZBstL
cX/8MrIVoaifMGHaVUWzS/7/DJd9z7bDoWtUeU6jfYgS18xMl2TBBkFefQHh1JHa
o1VN6ksHti9qkEfNG65F5yQ7kiIWlx5gnQIDAQAB
-----END RSA PUBLIC KEY-----`;

const config: CapacitorConfig = {
  appId: "com.ycs.housing",
  appName: "نظام السكن",
  webDir: "dist",
  server: {
    androidScheme: "https",
  },
  plugins: {
    // التحديث التلقائي المُدار ذاتياً: يعتمد على /api/app/manifest و /api/app/bundle
    // من الخادم دون أي خدمة خارجية، وبلا أي مساس ببيانات المستخدم.
    // الحزم تُشفَّر وتُوقَّع، والتطبيق يرفض أي حزمة بلا توقيع صالح.
    CapacitorUpdater: {
      autoUpdate: false,
      updateUrl: "",
      statsUrl: "",
      publicKey: OTA_PUBLIC_KEY,
    },
  },
};

export default config;
