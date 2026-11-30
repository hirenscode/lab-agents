# SQLite investment trades

Use **Investment Trade Writer** to propose a trade and **Investment Trade Reader** to look up approved trades. Both are under **Tools → Data**. Give both setups the same ledger name, such as `securities`, and attach them to the agent handling trades. For delegated writes, send a **Task**. Each trade has its own approval in Chat or Inbox.

The investment ledger stores source timestamp, trade ID, platform, asset class, instrument, quote currency, side, quantity, unit price, fee, fee currency, and reported total. Asset class is `crypto`, `stock`, or `commodity`. Side is `BUY` or `SELL`. Timestamps preserve the source clock time. Include seconds and use the same time zone across source records when chronological comparison matters.

For the example BTC purchase, the writer takes these fields. The values for quantity, price, fee, and total are decimal strings.

```json
{
  "tradedAt": "2018-07-30 17:38:12",
  "tradeId": "47652696",
  "platform": "Coinbase Pro",
  "assetClass": "crypto",
  "instrument": "BTC",
  "currency": "USD",
  "side": "BUY",
  "quantity": "0.25000000",
  "unitPrice": "8000",
  "fee": "0",
  "totalAmount": "2000"
}
```

Enter the total exactly as the source reports it. Fees have their own column and can use another currency or asset via `feeCurrency`. The writer uses the quote currency when `feeCurrency` is omitted. If the source has no trade ID, omit it. The database deduplicates supplied trade IDs within the same platform, instrument, quote currency, and ledger.

## Read the ledger directly

Run this from the Lab Agents project directory.

```sh
sqlite3 -readonly -header -column data/nas-local/lab-agents.sqlite \
  "SELECT traded_at, trade_id, platform, asset_class, instrument, currency,
          side, quantity, unit_price, fee, fee_currency, total_amount
   FROM investment_trade_details
   WHERE ledger = 'securities'
   ORDER BY traded_at, id;"
```

The view displays exact decimal values. For SQL arithmetic, query the `investment_trades` table. Columns ending in `_scaled` store integers scaled by 100,000,000 and support up to eight fractional digits. Group money totals by currency before adding them. The agent reader returns newest trade dates first and supports inclusive date filters, instrument, asset class, currency, trade ID, and pagination.

Existing cash ledger entries stay in `ledger_transactions`. Review the source records when adding historical trades so the original values can be checked during approval.
