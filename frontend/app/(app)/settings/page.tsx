"use client";

import { useEffect } from "react";
import { Loader } from "@/components/ui";
import { routePath } from "@/lib/nav";

/** الإعدادات أصبحت تبويباً داخل واجهة إدارة النظام الموحّدة — يُبقى المسار القديم للتحويل فقط. */
export default function SettingsRedirectPage() {
  useEffect(() => {
    window.location.replace(routePath("/admin?tab=settings"));
  }, []);

  return <Loader label="جارٍ فتح الإعدادات..." />;
}
