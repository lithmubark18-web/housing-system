"use client";

import { useEffect } from "react";
import { bootAppUpdater } from "@/lib/appUpdater";
import { flushSmsQueue } from "@/lib/sms";

/** يعمل مرة واحدة عند إقلاع التطبيق: التحديث التلقائي (OTA) وإرسال الرسائل المعلّقة. */
export default function AppBoot() {
  useEffect(() => {
    void bootAppUpdater();
    void flushSmsQueue().catch(() => undefined);
  }, []);
  return null;
}
