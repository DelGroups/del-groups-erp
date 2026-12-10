import { supabase } from "@/lib/supabase";
import { payableAccounts } from "@/lib/currency/rates";
import type { Employee, EmployeeInsert } from "@/types/database.types";
import type { TablesUpdate } from "@/types/supabase.generated";
import { toJson } from "@/lib/supabase/json";
import { normalizeEmployee, toEmployeeDbRow } from "@/types/database.types";

export async function fetchEmployees(): Promise<Employee[]> {
  const { data, error } = await supabase
    .from("employees")
    .select("*")
    .order("full_name", { ascending: true });

  if (error) {
    console.error("Employees fetch error:", error.message);
    return [];
  }

  return (data || []).map((row) => normalizeEmployee(row as Record<string, unknown>));
}

export async function createEmployee(
  payload: EmployeeInsert
): Promise<{ ok: boolean; error?: string }> {
  const row = toEmployeeDbRow(payload);
  const { error } = await supabase.from("employees").insert([row]);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export async function updateEmployee(
  id: string,
  payload: Partial<EmployeeInsert>
): Promise<{ ok: boolean; error?: string }> {
  const patch: TablesUpdate<"employees"> = {};

  if (payload.employee_code != null) {
    const employeeCode = payload.employee_code.trim();
    patch.employee_code = employeeCode;
    patch.code = employeeCode;
  }
  if (payload.full_name != null) patch.full_name = payload.full_name.trim();
  if (payload.role != null) patch.role = payload.role.trim();
  if (payload.department != null) patch.department = payload.department.trim();
  if (payload.phone !== undefined) patch.phone = payload.phone?.trim() || null;
  if (payload.base_salary != null) patch.base_salary = Number(payload.base_salary) || 0;
  if (payload.default_commission != null) {
    patch.default_commission = Number(payload.default_commission) || 0;
  }
  if (payload.status != null) patch.status = payload.status.trim();
  if (payload.fin_code !== undefined) patch.fin_code = payload.fin_code?.trim() || null;
  if (payload.iban !== undefined) patch.iban = payload.iban?.trim() || null;
  if (payload.bank_name !== undefined) patch.bank_name = payload.bank_name?.trim() || null;
  if (payload.hire_date !== undefined) patch.hire_date = payload.hire_date || null;
  if (payload.contract_end_date !== undefined) {
    patch.contract_end_date = payload.contract_end_date || null;
  }
  if (payload.emergency_phone !== undefined) {
    patch.emergency_phone = payload.emergency_phone?.trim() || null;
  }
  if (payload.documents_json !== undefined) {
    patch.documents_json = toJson(payload.documents_json ?? {});
  }

  const { error } = await supabase
    .from("employees")
    .update(patch)
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export async function deleteEmployee(id: string): Promise<{ ok: boolean; error?: string }> {
  const { error } = await supabase.from("employees").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export async function fetchAccounts(): Promise<{ id: string; name: string; balance: number }[]> {
  const { data, error } = await supabase.from("accounts").select("*").order("name");
  if (error) return [];
  return payableAccounts(data).map((a) => ({
    id: a.id as string,
    name: a.name as string,
    balance: Number(a.balance) || 0,
  }));
}
