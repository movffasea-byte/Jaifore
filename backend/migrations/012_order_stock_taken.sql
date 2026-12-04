-- What an order actually took out of stock, as { "productId": quantity }.
-- Checkout caps the stock change at zero (backorders), so the ordered quantity
-- can be more than what was taken. Cancelling puts back only this amount.
-- NULL on orders placed before this column existed: those are not restocked
-- automatically because the amount taken is unknown.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS stock_taken JSONB;
