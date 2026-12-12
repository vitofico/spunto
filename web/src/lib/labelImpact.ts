export type LabelImpact = {
  notes: number;
  revision?: string;
  descendants?: string[];
  samples?: { id: string; before: string; after: string }[];
};
