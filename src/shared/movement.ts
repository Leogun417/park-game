export interface MovementEvent<Model> {
  type: 'movement';
  id: string;
  direction: 'in' | 'out';
  reason: string;
  slotId: string;
  slotIndex: number;
  lotOwnerId: string;
  valetAt?: number;
  valetMode?: 'relocate' | 'return';
  valetFree?: boolean;
  expiresAt?: number;
  parkingId: string | null;
  carId: string;
  carOwnerId: string;
  model: Model;
  by: string;
  message?: string;
}
