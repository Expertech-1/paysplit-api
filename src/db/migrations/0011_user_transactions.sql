-- Transaction history (FR-22/23): one row per ledger transaction that moves money in one of a
-- user's own accounts (salary or wallet), enriched with the record that caused it. A read model
-- only: balances still come from ledger_entries. security_invoker keeps RLS on the base tables.
CREATE VIEW "user_transactions" WITH (security_invoker = true) AS
WITH user_lines AS (
	SELECT
		e.transaction_id,
		a.user_id,
		sum(e.amount_minor) AS user_sum,
		(array_agg(w.id) FILTER (WHERE w.id IS NOT NULL))[1] AS wallet_id
	FROM ledger_entries e
	JOIN ledger_accounts a ON a.id = e.account_id AND a.user_id IS NOT NULL
	LEFT JOIN wallets w ON w.ledger_account_id = a.id
	GROUP BY e.transaction_id, a.user_id
)
SELECT
	t.id,
	ul.user_id,
	CASE t.kind::text
		WHEN 'salary_receipt' THEN
			CASE WHEN r.origin::text = 'admin_test' THEN 'test_pay_in' ELSE 'salary_received' END
		ELSE t.kind::text
	END AS type,
	CASE
		WHEN t.kind::text <> 'beneficiary_transfer' THEN 'successful'
		WHEN tr.status::text = 'queued' AND tr.initiated_at IS NOT NULL THEN 'retrying'
		WHEN tr.status::text = 'queued' THEN 'pending'
		ELSE tr.status::text
	END AS status,
	t.currency,
	t.description,
	-- Everything the transaction moved (its debits), and what it did to the user's own money:
	-- positive in, negative out, zero for a move between their own accounts.
	(SELECT sum(d.amount_minor) FROM ledger_entries d WHERE d.transaction_id = t.id AND d.amount_minor > 0) AS amount_minor,
	-ul.user_sum AS net_minor,
	ul.wallet_id,
	sa.beneficiary_id,
	r.id AS salary_receipt_id,
	sa.id AS allocation_id,
	tr.id AS transfer_id,
	coalesce(t.reverses_transaction_id, rv.id) AS related_transaction_id,
	t.created_at
FROM user_lines ul
JOIN ledger_transactions t ON t.id = ul.transaction_id
LEFT JOIN salary_receipts r ON r.ledger_transaction_id = t.id
-- A split's posting, or the original posting a reversal undoes.
LEFT JOIN split_allocations sa ON sa.ledger_transaction_id = coalesce(t.reverses_transaction_id, t.id)
LEFT JOIN transfers tr ON tr.allocation_id = sa.id
-- The reversal that returned this transaction's money to the user, if any.
LEFT JOIN ledger_transactions rv ON rv.reverses_transaction_id = t.id
	AND EXISTS (
		SELECT 1 FROM ledger_entries re
		JOIN ledger_accounts ra ON ra.id = re.account_id
		WHERE re.transaction_id = rv.id AND ra.user_id = ul.user_id
	);
