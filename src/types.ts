export type GoalMode = 'cut' | 'maintain' | 'bulk';

export type FoodSource =
  | 'preset'
  | 'cache'
  | 'tempo'
  | 'usda'
  | 'off'
  | 'groq'
  | 'siliconflow'
  | 'manual';

export interface UserProfile {
  age: number;
  sex: 'male' | 'female';
  heightCm: number;
  weightKg: number;
  activity: number;
  goal: GoalMode;
  targetKcal: number;
  targetProteinG: number;
  targetFatG: number;
  targetCarbsG: number;
  manualOverride: boolean;
  onboarded: boolean;
}

export interface FoodCandidate {
  id: string;
  name: string;
  servingLabel: string;
  kcal: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
  source: FoodSource;
}

export interface MealSubItem {
  id: string;
  query: string;
  selected: FoodCandidate;
  qty: number;
  candidates: FoodCandidate[];
}

export interface MealEntry {
  id: string;
  date: string; // YYYY-MM-DD local
  time: string; // HH:mm
  name: string;
  rawQuery?: string;
  source: string;
  multiplier: number;
  kcal: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
  items?: MealSubItem[];
}

export interface AppSettings {
  allowPaidFallback: boolean;
  gistId: string;
  lastSyncAt?: string;
  gistAuthError?: boolean;
}

export interface ServerStatus {
  passcodeConfigured: boolean;
  authenticated: boolean;
  groqConfigured: boolean;
  siliconflowConfigured: boolean;
  gistConfigured: boolean;
  gistId: string;
}

export interface MacroTotals {
  kcal: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
}

export interface WarningStatus {
  level: 'ok' | 'warn' | 'over';
  messages: string[];
}

// [name, kcal_per_100g, protein_g, fat_g, carbs_g]
export type CompactFoodTuple = [string, number, number, number, number];
