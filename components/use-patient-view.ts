"use client";
import { useEffect } from "react";
import { api } from "@/lib/api";
import type { PatientScreen } from "@/lib/server/audit-events";

/**
 * Tells the audit trail that this patient's record is on screen. The server writes it at most once in ten minutes for
 * the same person, patient and screen. A failure never gets in the way of the screen.
 */
export function usePatientView(patientId: number | string | null | undefined, screen: PatientScreen) {
  const id = Number(patientId) || 0;
  useEffect(() => {
    if (id) void api("/api/audit/access", { method: "POST", body: { what: "patient", patientId: id, screen } }).catch(() => {});
  }, [id, screen]);
}
