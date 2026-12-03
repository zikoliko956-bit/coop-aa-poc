const path = require('path')
const { Testkit } = require('aa-testkit')
const { Network } = Testkit({
  TESTDATA_DIR: path.join(__dirname, '../testdata'),
})

describe('Adversarial Token Registry drawer authorization', function () {
  this.timeout(120 * 1000)

  before(async () => {
    this.network = await Network.create()
      .with.wallet({ alice: 100e9, bob: 100e9 })
      .with.asset({ asset: { cap: 1e15 } })
      .with.agent({ tr: path.join(__dirname, '../token-registry.oscript') })
      .run()
    this.alice = this.network.wallet.alice
    this.bob = this.network.wallet.bob
    this.aliceAddress = await this.alice.getAddress()
    this.bobAddress = await this.bob.getAddress()
    this.aaAddress = this.network.agent.tr
    this.asset = this.network.asset.asset
    this.symbol = 'TST'
    this.amount = 0.1e9

    const { unit, error } = await this.alice.triggerAaWithData({
      toAddress: this.aaAddress,
      amount: this.amount,
      data: {
        symbol: this.symbol,
        asset: this.asset,
        decimals: 6,
        description: 'local drawer authorization test',
        drawer: 7,
      },
    })
    expect(error).to.be.null
    const { response } = await this.network.getAaResponseToUnit(unit)
    expect(response.bounced).to.be.false
  })

  it('does not let Bob withdraw Alice\'s drawer by supplying Alice\'s address', async () => {
    const { unit, error } = await this.bob.triggerAaWithData({
      toAddress: this.aaAddress,
      amount: 1e4,
      data: {
        withdraw: 1,
        amount: this.amount,
        symbol: this.symbol,
        asset: this.asset,
        drawer: 7,
        address: this.aliceAddress,
      },
    })
    expect(error).to.be.null
    const { response } = await this.network.getAaResponseToUnit(unit)
    expect(response.bounced).to.be.true
    expect(response.response.error).to.equal('not enough funds in this drawer')
  })

  it('allows a third party to move only an expired drawer balance, without paying that caller', async () => {
    const { time_error } = await this.network.timetravel({ shift: '7d' })
    expect(time_error).to.be.undefined

    const { unit, error } = await this.bob.triggerAaWithData({
      toAddress: this.aaAddress,
      amount: 1e4,
      data: {
        move: 1,
        address: this.aliceAddress,
        drawer: 7,
        symbol: this.symbol,
        asset: this.asset,
      },
    })
    expect(error).to.be.null
    const { response } = await this.network.getAaResponseToUnit(unit)
    expect(response.bounced).to.be.false

    const { vars } = await this.alice.readAAStateVars(this.aaAddress)
    const aliceDrawer7 = this.aliceAddress + '_7_' + this.symbol + '_' + this.asset
    const aliceDrawer0 = this.aliceAddress + '_0_' + this.symbol + '_' + this.asset
    expect(vars[aliceDrawer7] || 0).to.equal(0)
    expect(vars[aliceDrawer0]).to.equal(this.amount)

    const { unit: bobUnit, error: bobError } = await this.bob.triggerAaWithData({
      toAddress: this.aaAddress,
      amount: 1e4,
      data: {
        withdraw: 1,
        amount: this.amount,
        symbol: this.symbol,
        asset: this.asset,
        drawer: 0,
      },
    })
    expect(bobError).to.be.null
    const { response: bobResponse } = await this.network.getAaResponseToUnit(bobUnit)
    expect(bobResponse.bounced).to.be.true
    expect(bobResponse.response.error).to.equal('not enough funds in this drawer')

    const { unit: aliceUnit, error: aliceError } = await this.alice.triggerAaWithData({
      toAddress: this.aaAddress,
      amount: 1e4,
      data: {
        withdraw: 1,
        amount: this.amount,
        symbol: this.symbol,
        asset: this.asset,
        drawer: 0,
      },
    })
    expect(aliceError).to.be.null
    const { response: aliceResponse } = await this.network.getAaResponseToUnit(aliceUnit)
    expect(aliceResponse.bounced).to.be.false
    expect(aliceResponse.response_unit).to.be.validUnit

    const { unitObj } = await this.alice.getUnitInfo({ unit: aliceResponse.response_unit })
    const payment = unitObj.messages.find(m => m.app === 'payment')
    const payout = payment.payload.outputs.find(out => out.address === this.aliceAddress)
    expect(payout.amount).to.equal(this.amount)
  })

  after(async () => {
    if (this.network)
      await this.network.stop()
  })
})
