const path = require('path')
const { Testkit, Utils } = require('aa-testkit')
const { Network } = Testkit({
  TESTDATA_DIR: path.join(__dirname, '../testdata'),
})

describe('Adversarial Token Registry drawer authorization', function () {
  this.timeout(120 * 1000)

  before(async () => {
    this.network = await Network.create()
      .with.wallet({ alice: 100e9 })
      .with.asset({ asset: { cap: 1e15 } })
      .with.agent({ tr: path.join(__dirname, '../token-registry.oscript') })
      .run()

    this.alice = this.network.wallet.alice
    ;[this.bob] = await Utils.asyncStartHeadlessWallets(this.network, 1)
    this.aliceAddress = await this.alice.getAddress()
    this.bobAddress = await this.bob.getAddress()
    this.aaAddress = this.network.agent.tr
    this.asset = this.network.asset.asset

    const { unit: fundingUnit, error: fundingError } = await this.alice.sendBytes({
      toAddress: this.bobAddress, amount: 1e9,
    })
    expect(fundingError).to.be.null
    expect(fundingUnit).to.be.validUnit
    await this.network.witnessUntilStableOnNode(this.bob, fundingUnit)

    this.symbol = 'TST'
    this.amount = 0.1e9
    const { unit, error: registerError } = await this.alice.triggerAaWithData({
      toAddress: this.aaAddress, amount: this.amount,
      data: { symbol: this.symbol, asset: this.asset, decimals: 6,
        description: 'local adversarial authorization test', drawer: 7 },
    })
    expect(registerError).to.be.null
    const { response } = await this.network.getAaResponseToUnit(unit)
    expect(response.bounced).to.be.false
    expect(response.response.error).to.be.undefined

    // First owner withdrawal starts the drawer warm-up timer; it does not pay yet.
    const { unit: warmupUnit, error: warmupError } = await this.alice.triggerAaWithData({
      toAddress: this.aaAddress, amount: 1e4,
      data: { withdraw: 1, amount: this.amount, symbol: this.symbol,
        asset: this.asset, drawer: 7 },
    })
    expect(warmupError).to.be.null
    const { response: warmupResponse } = await this.network.getAaResponseToUnit(warmupUnit)
    expect(warmupResponse.bounced).to.be.false
    expect(warmupResponse.response_unit).to.be.null
  })

  it('rejects Bob withdrawing Alice drawer by supplying Alice address', async () => {
    const { unit, error } = await this.bob.triggerAaWithData({
      toAddress: this.aaAddress, amount: 1e4,
      data: { withdraw: 1, amount: this.amount, symbol: this.symbol,
        asset: this.asset, drawer: 7, address: this.aliceAddress },
    })
    expect(error).to.be.null
    const { response } = await this.network.getAaResponseToUnit(unit)
    expect(response.bounced).to.be.true
    expect(response.bounced).to.be.true
    expect(response.response.error).to.exist
  })

  it('allows public move after expiry but does not let Bob withdraw Alice balance', async () => {
    const { time_error } = await this.network.timetravel({ shift: '8d' })
    expect(time_error).to.be.undefined

    const { unit, error } = await this.bob.triggerAaWithData({
      toAddress: this.aaAddress, amount: 1e4,
      data: { move: 1, address: this.aliceAddress, drawer: 7,
        symbol: this.symbol, asset: this.asset },
    })
    expect(error).to.be.null
    const { response } = await this.network.getAaResponseToUnit(unit)
    console.log('BOB_MOVE_ERROR=' + JSON.stringify(response.response.error))
    expect(response.bounced).to.be.false

    const { vars } = await this.alice.readAAStateVars(this.aaAddress)
    const drawer7 = this.aliceAddress + '_7_' + this.symbol + '_' + this.asset
    const drawer0 = this.aliceAddress + '_0_' + this.symbol + '_' + this.asset
    expect(vars[drawer7]).to.be.undefined
    expect(vars[drawer0]).to.equal(this.amount)

    const { unit: bobWithdrawUnit, error: bobWithdrawError } = await this.bob.triggerAaWithData({
      toAddress: this.aaAddress, amount: 1e4,
      data: { withdraw: 1, amount: this.amount, symbol: this.symbol,
        asset: this.asset, drawer: 0 },
    })
    expect(bobWithdrawError).to.be.null
    const { response: bobWithdrawResponse } = await this.network.getAaResponseToUnit(bobWithdrawUnit)
    expect(bobWithdrawResponse.bounced).to.be.true
    expect(bobWithdrawResponse.response.error).to.be.an('object')
    expect(bobWithdrawResponse.response.error.message).to.be.a('string').and.not.empty

    const { unit: aliceWithdrawUnit, error: aliceWithdrawError } = await this.alice.triggerAaWithData({
      toAddress: this.aaAddress, amount: 1e4,
      data: { withdraw: 1, amount: this.amount, symbol: this.symbol,
        asset: this.asset, drawer: 0 },
    })
    expect(aliceWithdrawError).to.be.null
    const { response: aliceWithdrawResponse } = await this.network.getAaResponseToUnit(aliceWithdrawUnit)
    expect(aliceWithdrawResponse.bounced).to.be.false
    expect(aliceWithdrawResponse.response_unit).to.be.validUnit

    const { unitObj } = await this.alice.getUnitInfo({ unit: aliceWithdrawResponse.response_unit })
    const payment = unitObj.messages.find(m => m.app === 'payment')
    const payout = payment.payload.outputs.find(out => out.address === this.aliceAddress)
    expect(payout.amount).to.equal(this.amount)
  })

  after(async () => {
    if (this.network) await this.network.stop()
  })
})
