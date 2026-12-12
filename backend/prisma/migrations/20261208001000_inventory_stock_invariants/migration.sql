ALTER TABLE "InventoryStock"
ADD CONSTRAINT "InventoryStock_quantity_invariant"
CHECK ("on_hand" >= 0 AND "reserved" >= 0 AND "reserved" <= "on_hand");
