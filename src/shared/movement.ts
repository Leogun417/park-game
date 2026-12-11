export interface MovementEvent<Model> {
  type: 'movement';
  id: string;
  direction: 'in' | 'out';
  reason: string;
  slotId: string;
  slotIndex: number;
  lotOwnerId: string;
  carId: string;
  carOwnerId: string;
  model: Model;
  by: string;
  message?: string;
}
