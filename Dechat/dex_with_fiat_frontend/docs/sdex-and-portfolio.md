# SDEX offers and portfolio

The connected wallet can create and cancel SDEX offers and review its open
offers and account balances from the **Offers** and **Portfolio** screens.
Offer review uses the seven-decimal precision defined by Stellar and only
allows assets present in the connected account's native balance or trustlines.
Offers remain on the SDEX until cancelled; Stellar offers do not have a
native automatic expiration time.

The account tools query Horizon on the wallet's selected supported network.
Open-offer and balance requests are scoped to the connected account. A Horizon
failure is shown as unavailable data, separately from a successful empty
result. Portfolio prices are indicative, denominated in USD, timestamped, and
shown only when a supported live price is available; a failed price request
never changes or hides the raw balance. Native XLM is currently the only asset
with a trusted price mapping; trustline symbols alone are not sufficient to
establish an issuer's identity or valuation.

Creating an offer requires a separate review step before the wallet is asked
to sign. Cancelling an offer shows its identifier and asset pair, then refreshes
the offer on Horizon and verifies the connected wallet again before requesting
the signature. Only the seller account can cancel that offer; a changed offer
must be refreshed and confirmed again, and a successful submission immediately
removes the offer from the local open-offer list.
