const path = require('path')
const fs = require('fs')

describe('COOP referral bonus compounding', function () {
	this.timeout(600000)

	before(async () => {
		this.network = await Network.create()
			.with.numberOfWitnesses(1)
			.with.agent({ governance_base: path.join(__dirname, '../governance.oscript') })
			.with.wallet({ alice: 1000e9 })
			.with.wallet({ bob: 1000e9 })
			.with.wallet({ carol: 1000e9 })
			.with.wallet({ dave: 1000e9 })
			.with.wallet({ messagingAttestor: 1e9 })
			.with.wallet({ realNameAttestor: 1e9 })
			.run()

		this.alice = this.network.wallet.alice
		this.bob = this.network.wallet.bob
		this.carol = this.network.wallet.carol
		this.dave = this.network.wallet.dave
		this.messagingAttestor = this.network.wallet.messagingAttestor
		this.realNameAttestor = this.network.wallet.realNameAttestor

		this.aliceAddress = await this.alice.getAddress()
		this.bobAddress = await this.bob.getAddress()
		this.carolAddress = await this.carol.getAddress()
		this.daveAddress = await this.dave.getAddress()
		this.messagingAttestorAddress = await this.messagingAttestor.getAddress()
		this.realNameAttestorAddress = await this.realNameAttestor.getAddress()
	})

	it('quantifies repeated referral bonuses applied to earlier emission intervals', async () => {
		const { error: freezeError } = await this.network.timefreeze()
		expect(freezeError).to.be.null

		let coop = fs.readFileSync(path.join(__dirname, '../coop.oscript'), 'utf8')
		coop = coop.replace(/messaging_attestors: '[\w:]*'/, "messaging_attestors: '" + this.messagingAttestorAddress + "'")
		coop = coop.replace(/real_name_attestors: '[\w:]*'/, "real_name_attestors: '" + this.realNameAttestorAddress + "'")

		const { address: coopAddress, error: deployError } = await this.alice.deployAgent(coop)
		expect(deployError).to.be.null
		this.coopAddress = coopAddress

		const { unit: defineUnit, error: defineError } = await this.alice.triggerAaWithData({
			toAddress: this.coopAddress,
			amount: 10000,
			data: { define: 1 },
		})
		expect(defineError).to.be.null
		expect(defineUnit).to.be.validUnit
		const { response: defineResponse } = await this.network.getAaResponseToUnitOnNode(this.alice, defineUnit)
		expect(defineResponse.bounced).to.be.false
		expect(defineResponse.response.error).to.be.undefined
		this.asset = defineResponse.response.responseVars.asset

		const attest = async (wallet, address, username, userId) => {
			const { unit, error } = await this.messagingAttestor.sendMulti({
				messages: [{
					app: 'attestation',
					payload: {
						address,
						profile: { username, userId },
					},
				}],
			})
			expect(error).to.be.null
			expect(unit).to.be.validUnit
			await this.network.witnessUntilStable(unit)

			const { unit: realNameUnit, error: realNameError } = await this.realNameAttestor.sendMulti({
				messages: [{
					app: 'attestation',
					payload: {
						address,
						profile: { user_id: userId },
					},
				}],
			})
			expect(realNameError).to.be.null
			expect(realNameUnit).to.be.validUnit
			await this.network.witnessUntilStable(realNameUnit)
		}

		await attest(this.alice, this.aliceAddress, 'alice', 'alice-id')
		await attest(this.bob, this.bobAddress, 'bob', 'bob-id')
		await attest(this.carol, this.carolAddress, 'carol', 'carol-id')
		await attest(this.dave, this.daveAddress, 'dave', 'dave-id')

		const depositBytes = async (wallet, ref) => {
			const data = { deposit: 1, term: 500 }
			if (ref) {
				data.ref = ref
				data.no_referrer_deposit_reward = true
			}
			const { unit, error } = await wallet.triggerAaWithData({
				toAddress: this.coopAddress,
				amount: 50.1e9 + 10000,
				data,
			})
			expect(error).to.be.null
			expect(unit).to.be.validUnit
			const { response } = await this.network.getAaResponseToUnitOnNode(wallet, unit)
			expect(response.bounced).to.be.false
			expect(response.response.error).to.be.undefined
			expect(response.response.responseVars.message).to.eq('Deposited')
		}

		await depositBytes(this.alice)
		await depositBytes(this.bob)

		const { unit: voteUnit, error: voteError } = await this.bob.triggerAaWithData({
			toAddress: this.coopAddress,
			amount: 10000,
			data: {
				vote: 1,
				for: this.aliceAddress,
				strength: 2.5,
			},
		})
		expect(voteError).to.be.null
		expect(voteUnit).to.be.validUnit
		const { response: voteResponse } = await this.network.getAaResponseToUnitOnNode(this.bob, voteUnit)
		expect(voteResponse.bounced).to.be.false
		expect(voteResponse.response.error).to.be.undefined
		expect(voteResponse.response.responseVars.message).to.eq('Voted')

		const { vars: beforeVars } = await this.bob.readAAStateVars(this.coopAddress)
		const bobBefore = beforeVars['user_' + this.bobAddress]
		const stateBefore = beforeVars.state
		expect(bobBefore.votes).to.be.gt(0)

		await this.network.timetravel({ shift: '30d' })
		await depositBytes(this.carol, this.bobAddress)
		const { vars: firstVars } = await this.bob.readAAStateVars(this.coopAddress)
		const bobAfterFirst = firstVars['user_' + this.bobAddress]
		const stateAfterFirst = firstVars.state
		expect(bobAfterFirst.total_balance).to.be.gt(bobBefore.total_balance)

		await this.network.timetravel({ shift: '30d' })
		await depositBytes(this.dave, this.bobAddress)
		const { vars: secondVars } = await this.bob.readAAStateVars(this.coopAddress)
		const bobAfterSecond = secondVars['user_' + this.bobAddress]
		const stateAfterSecond = secondVars.state
		expect(bobAfterSecond.total_balance).to.be.gt(bobAfterFirst.total_balance)

		const voteShare = 0.5
		const votes = bobBefore.votes
		const delta1LiquidPerVote = stateAfterFirst.liquid_emissions_per_vote - bobBefore.last_liquid_emissions_per_vote
		const delta1LiquidPerVb = stateAfterFirst.liquid_emissions_per_vb - bobBefore.last_liquid_emissions_per_vb
		const delta2LiquidPerVote = stateAfterSecond.liquid_emissions_per_vote - stateAfterFirst.liquid_emissions_per_vote
		const delta2LiquidPerVb = stateAfterSecond.liquid_emissions_per_vb - stateAfterFirst.liquid_emissions_per_vb
		const baselineLiquid = (bobBefore.liquid_balance || 0) +
			voteShare * votes * (delta1LiquidPerVote + delta2LiquidPerVote) +
			(1 - voteShare) * votes * (
				bobBefore.total_balance * delta1LiquidPerVb +
				bobAfterFirst.total_balance * delta2LiquidPerVb
			)
		const predictedActualLiquid = (bobBefore.liquid_balance || 0) +
			voteShare * votes * (delta1LiquidPerVote + delta2LiquidPerVote) +
			(1 - voteShare) * votes * bobAfterSecond.total_balance * (delta1LiquidPerVb + delta2LiquidPerVb)

		const delta1LockedPerVote = stateAfterFirst.locked_emissions_per_vote - bobBefore.last_locked_emissions_per_vote
		const delta1LockedPerVb = stateAfterFirst.locked_emissions_per_vb - bobBefore.last_locked_emissions_per_vb
		const delta2LockedPerVote = stateAfterSecond.locked_emissions_per_vote - stateAfterFirst.locked_emissions_per_vote
		const delta2LockedPerVb = stateAfterSecond.locked_emissions_per_vb - stateAfterFirst.locked_emissions_per_vb
		const baselineLockedIncrement =
			voteShare * votes * (delta1LockedPerVote + delta2LockedPerVote) +
			(1 - voteShare) * votes * (
				bobBefore.total_balance * delta1LockedPerVb +
				bobAfterFirst.total_balance * delta2LockedPerVb
			)
		const predictedActualLockedIncrement =
			voteShare * votes * (delta1LockedPerVote + delta2LockedPerVote) +
			(1 - voteShare) * votes * bobAfterSecond.total_balance * (delta1LockedPerVb + delta2LockedPerVb)

		expect(predictedActualLiquid).to.be.gt(baselineLiquid)
		expect(predictedActualLockedIncrement).to.be.gt(baselineLockedIncrement)

		const { unit: claimUnit, error: claimError } = await this.bob.triggerAaWithData({
			toAddress: this.coopAddress,
			amount: 10000,
			data: { claim: 1 },
		})
		expect(claimError).to.be.null
		expect(claimUnit).to.be.validUnit
		const { response: claimResponse } = await this.network.getAaResponseToUnitOnNode(this.bob, claimUnit)
		expect(claimResponse.bounced).to.be.false
		expect(claimResponse.response.error).to.be.undefined
		expect(claimResponse.response.responseVars.message).to.eq('Claimed')

		const { unitObj } = await this.bob.getUnitInfo({ unit: claimResponse.response_unit })
		const payments = Utils.getExternalPayments(unitObj)
		const bobPayment = payments.find(p => p.asset === this.asset && p.address === this.bobAddress)
		expect(bobPayment).to.exist
		expect(bobPayment.amount).to.eq(Math.floor(predictedActualLiquid))
		expect(bobPayment.amount).to.be.gt(Math.floor(baselineLiquid))

		const { vars: claimedVars } = await this.bob.readAAStateVars(this.coopAddress)
		const claimedBob = claimedVars['user_' + this.bobAddress]
		const actualLockedIncrement = claimedBob.locked_rewards - (bobBefore.locked_rewards || 0)
		expect(actualLockedIncrement).to.be.closeTo(predictedActualLockedIncrement, 1e-5)
		expect(actualLockedIncrement).to.be.gt(baselineLockedIncrement)

		console.log('MULTI_REFERRAL_COMPOUNDING', JSON.stringify({
			initialBalance: bobBefore.total_balance,
			afterFirstReferralBalance: bobAfterFirst.total_balance,
			afterSecondReferralBalance: bobAfterSecond.total_balance,
			referralBalanceAdded: bobAfterSecond.total_balance - bobBefore.total_balance,
			baselineLiquid: baselineLiquid,
			actualLiquid: claimedBob.liquid_balance,
			predictedActualLiquid: predictedActualLiquid,
			liquidExcess: predictedActualLiquid - baselineLiquid,
			baselineLockedIncrement: baselineLockedIncrement,
			actualLockedIncrement: actualLockedIncrement,
			lockedExcess: actualLockedIncrement - baselineLockedIncrement,
			bobVotes: votes,
			stateBeforeTotalVotesBal: stateBefore.total_votes_bal,
			stateAfterFirstTotalVotesBal: stateAfterFirst.total_votes_bal,
			stateAfterSecondTotalVotesBal: stateAfterSecond.total_votes_bal,
		}))
	})

	after(async () => {
		if (this.network) await this.network.stop()
	})
})

// This fixture runs only against the local aa-testkit network.
