import { PICKUP_ADDRESS, SALES_PHONE } from '../lib/constants';

// One 4 x 6 in price sticker, laid out like the hand-written one. Black only: it prints on a thermal printer.
export const PRICE_TAG_CSS = `
  .ptag { width: 4in; height: 6in; box-sizing: border-box; padding: .14in .16in; background: #fff; color: #000; overflow: hidden; display: flex; flex-direction: column; gap: .1in; font-family: Arial, Helvetica, sans-serif; outline: 1px dashed #bbb; }
  .ptag * { box-sizing: border-box; margin: 0; padding: 0; }
  .ptag .head { display: flex; align-items: center; gap: .12in; border-bottom: 1.5pt solid #000; padding-bottom: .09in; }
  .ptag .head img { width: 1.3in; height: auto; }
  .ptag .biz { font-size: 8.5pt; line-height: 1.35; }
  .ptag .biz b { display: block; font-size: 15pt; white-space: nowrap; }
  .ptag .banner { background: #000; color: #fff; text-align: center; font-weight: 800; font-size: 11pt; letter-spacing: .03em; white-space: nowrap; padding: .035in .03in; border-radius: .08in; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  /* A stage sticker spends .3in on the banner, so the rest is tightened to keep the model box whole. */
  .ptag.staged { gap: .06in; padding-top: .1in; padding-bottom: .1in; }
  .ptag.staged .head { padding-bottom: .05in; }
  .ptag.staged .head img { width: .9in; }
  .ptag.staged .biz b { font-size: 13pt; }
  .ptag.staged .biz { font-size: 7.5pt; line-height: 1.25; }
  .ptag.staged .price h4 { height: .34in; }
  .ptag.staged .price p { height: .5in; }
  .ptag.staged .fill { height: .8in; }
  .ptag.staged .line { height: .24in; }
  .ptag.staged .last { height: .78in; padding: .06in .12in; }
  .ptag.staged .row { height: .3in; }
  .ptag .was { font-size: 8pt; font-weight: 700; text-decoration: line-through; margin-top: -.02in; }
  .ptag .prices { display: flex; gap: .12in; }
  .ptag .box { border: 1.5pt solid #000; border-radius: .12in; }
  .ptag .price { flex: 1; min-width: 0; display: flex; flex-direction: column; text-align: center; }
  .ptag .price h4 { font-size: 9pt; line-height: 1.15; height: .4in; display: flex; align-items: center; justify-content: center; border-bottom: 1.5pt solid #000; padding: 0 .05in; }
  .ptag .price p { height: .62in; display: flex; align-items: center; justify-content: center; font-weight: 800; font-size: 19pt; white-space: nowrap; }
  .ptag .price p.is-big { font-size: 16pt; }
  .ptag .what { flex: 1; min-height: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; gap: .07in; padding: .08in .1in; overflow: hidden; }
  .ptag .name { font-size: 15pt; font-weight: 700; line-height: 1.15; max-height: 3.45em; overflow: hidden; }
  .ptag .name.is-long { font-size: 12pt; }
  .ptag .name.is-xlong { font-size: 9.5pt; max-height: 5em; }
  .ptag .detail { font-size: 10pt; font-weight: 700; }
  .ptag .model { font-size: 13pt; font-weight: 700; overflow-wrap: anywhere; }
  .ptag .small { font-size: 8pt; }
  .ptag .what > * { flex-shrink: 0; }
  .ptag .what:has(.detail) { gap: .03in; padding: .04in .08in; }
  .ptag .pair { display: flex; gap: .12in; }
  .ptag .fill { flex: 1; height: .92in; padding: .08in .1in; font-size: 10pt; font-weight: 700; }
  /* The size line needs room: the write-in boxes give it up. */
  .ptag.sized .fill { height: .7in; }
  .ptag.sized .last { height: .8in; }
  .ptag .line { border-bottom: 1pt solid #000; height: .29in; }
  .ptag.sized .line { height: .2in; }
  .ptag .last { height: .94in; padding: .1in .12in; font-size: 11pt; font-weight: 700; }
  .ptag.sized .row { height: .29in; }
  .ptag .row { display: flex; align-items: flex-end; gap: .08in; height: .35in; }
  .ptag .row span { flex: 1; border-bottom: 1pt solid #000; }
`;

export default function PriceTag({ tag }) {
  return (
    <div className={'ptag' + (tag.stage ? ' staged' : '') + (tag.size ? ' sized' : '')}>
      <div className="head">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/bargain-bay-logo-print.png" alt="Bargain Bay" />
        <div className="biz">
          <b>BARGAIN BAY</b>
          bargainbay.ca<br />{SALES_PHONE}<br />
          {PICKUP_ADDRESS.split(',')[0]},<br />{PICKUP_ADDRESS.split(',').slice(1).join(',').trim()}
        </div>
      </div>
      {tag.stage && <div className="banner">{tag.stage.banner}</div>}
      <div className="prices">
        <div className="box price"><h4>MARKET PRICE</h4><p className={tag.market.length > 8 ? 'is-big' : ''}>{tag.market ? `$${tag.market}` : ''}</p></div>
        <div className="box price"><h4>{tag.stage ? <span>{tag.stage.priceLabel.split('\n').map((l, i) => <span key={i}>{i ? <br /> : null}{l}</span>)}</span> : <>BARGAIN BAY<br />PRICE</>}</h4><p className={tag.price.length > 8 ? 'is-big' : ''}>{tag.price ? `$${tag.price}` : ''}</p></div>
      </div>
      <div className="box what">
        <div className={'name' + (tag.name.length > (tag.size ? 0 : tag.detail ? 28 : 48) ? ' is-long' : '') + (tag.name.length > 70 ? ' is-xlong' : '')}>{tag.name}</div>
        {tag.size && <div className="detail">{tag.size}</div>}
        {tag.detail && <div className="detail">{tag.detail}</div>}
        {tag.model && <div className="model">{tag.model}</div>}
        <div className="small">{[tag.condition, tag.sku].filter(Boolean).join(' · ')}</div>
      </div>
      <div className="pair">
        <div className="box fill">SOLD TO:<div className="line" /><div className="line" /></div>
        <div className="box fill">INVOICE #:<div className="line" /><div className="line" /></div>
      </div>
      <div className="box last">
        <div className="row">DELIVERY DATE:<span /></div>
        <div className="row">SOLD AT:<span /></div>
      </div>
    </div>
  );
}
