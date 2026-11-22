---
title: CS229 Lecture3
publish: true
tags:
  - ML
  - CS
  - Stanford
created: 2026-11-22T07:18:11.584Z
modified: 2026-11-22T07:18:11.584Z
description: Locally weighted Reg  & Logistic Reg
---
## Key ideas

### Parametric learning algorithm vs Non-parametric learning algorithm

参数是否内生是两者区别

### Locally weighted reg(局部加权线性回归)

本质上是用直线拟合局部的曲线
损失函数
$$
Loss = \sum^{m}_{i=1}\omega^{(i)}(y^{i}-\theta^{\top}x^{i})^2
$$
其中
$$
\omega = \exp({-\frac{(x-x^i)^2}{2\tau^2}})
$$
权重把$x$和$x^i$的距离压缩到$[0,1]$之间，给距离较近的点更大的权重。
$\tau$是带宽参数（bandwidth）决定了观察窗口，其越大，观察窗口就越大，拟合的曲线也就越平滑，反之会呈现锯齿状。

比较适用于低维度数据（计算成本）

###  Probability Interpretation

为什么我们在损失函数中使用平方，而不是三次方四次方。

我们假定残差$\epsilon～N(0,\sigma^2)$（自然被解释变量也服从正态分布）

在这个前提，残差平方和等价于极大似然估计（MLE）

$$
L(\theta)=\prod^{m}_{i=1}p(y^i|x^i;\theta)
=\prod^{m}_{i=1}\frac{1}{\sqrt{2\pi}\sigma}\exp({-\frac{(y^i-\theta^{\top}x^i)^2}{2\sigma^2}})
$$

技术上，我们采用取对数的方式来求最大值，即求$\theta$使得$(y^i-\theta^{\top}x^i)^{2}$最小，从而我们解释了为何是平方。

### Logistic Reg

对于二分类问题，我们使用传统OLS，模型受到训练集的影响非常大(如图)

![[Pasted image 20261119012443.png]]

另一个重要的问题是，二分类问题只需要0、1，而OLS可以输出负数/大于1的数，这是奇怪的。

于是我们引入Logistic Reg

令假设函数为sigmoid函数
$$
h_\theta(x)=g(\theta^{\top}x)=\frac{1}{1+e^{-\theta^{\top}x}}
$$
关于x和y的假设：

1. $P(Y=1|x;\theta) = h_{\theta}(x)$
2. $P(Y=0|x;\theta) = 1-h_{\theta}(x)$
3.  $y\in\{0,1\}$
4. $P(y|x;\theta)=h_{\theta}(x)^y(1-h_{\theta}(x))^{1-y}$

基于此我们使用MLE，基于以上假设，我们最终得到Logistic Reg的Loss是交叉熵损失函数

参数更新方程$\theta_j :=\theta_j+ \alpha\frac{\partial}{\partial\theta_j}l(\theta)=\theta_j+ \alpha\sum^{m}_{i=1}(y-h_\theta(x^i))x_j^i=\theta_j-\alpha\sum^{m}_{i=1}(h_\theta(x^i)-y)x_j^i$

我们选择sigmoid的原因之一是：似然函数是凹函数，极值点即为最值点。

事实上，在一定前提下，更新方程都可以写为上面的形式

### Newton Method

优点：可以用更少的步骤迭代到最优解

我们希望找到极大似然函数的最大值，等价于找到其导数的零点。

牛顿法就是在从一个初始点开始做函数切线，找到切线与x轴的交点的横坐标对应的函数上的点，继续过这一点做切线……

我们根据牛顿法有迭代方程：

$$
\theta^{(t+1)} = \theta^{t}-\frac{\ell^{'}(\theta^t)}{\ell^{''}(\theta^t)}
$$
Newton Method的error满足二次规律：0.01，0.0001……，因此我们用到的迭代步骤会非常小。

当$\theta$是向量时：

$$
\theta^{t+1}=\theta^t+\mathbf{H}^{-1}\nabla_\theta\ell
$$
由于在高维进行矩阵运算开销会很大，因此Newton Method的缺点是不太适合高维数据。